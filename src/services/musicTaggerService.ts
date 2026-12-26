import { AnalysisResult, AnalyzedStatus, AUDIO_EXTENSIONS } from "../shared/types";
import { app } from "electron";
import * as fs from "fs";
import * as path from "path";
import NodeID3 from "node-id3";
import {
  transformAnalysisToMetadata as transformToMetadata,
  mergeMetadata as mergeMetadataFields,
  prepareMetadataForWriting,
  normalizeTXXXArray,
  MergeStrategy,
  CommentStrategy,
} from "./id3MetadataHelpers";

import { getSettings } from "./settingsService";

export async function hasBeenAnalyzed(audioPath: string): Promise<boolean> {
  const isAnalyzed = await readAnalysisFromFile(audioPath);
  if (isAnalyzed) return true;

  try {
    const metadata = await readMetadata(audioPath);
    if (metadata) {
      if (metadata.encodedBy === "AI Music Tagger" || metadata.encoder === "AI Music Tagger") {
        return true;
      }
      if (metadata.userDefinedText) {
        const txxx = Array.isArray(metadata.userDefinedText)
          ? metadata.userDefinedText
          : [metadata.userDefinedText];
        if (txxx.some((t: any) => t.description === "Schema Version")) {
          return true;
        }
      }
    }
  } catch (err) {
    // Ignore error reading metadata
  }
  return false;
}

export async function checkHasBeenAnalyzedBatch(
  audioPaths: string[],
  concurrency = 8
): Promise<AnalyzedStatus[]> {
  if (audioPaths.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, audioPaths.length));
  const results: AnalyzedStatus[] = new Array(audioPaths.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < audioPaths.length) {
      const currentIndex = nextIndex++;
      const audioPath = audioPaths[currentIndex];
      const isAnalyzed = await hasBeenAnalyzed(audioPath);
      results[currentIndex] = { path: audioPath, isAnalyzed };
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

function checkIsLocalDev(): boolean {
  if (app && !app.isPackaged) {
    return true;
  }
  if (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "dev") {
    return true;
  }
  if (process.versions && process.versions.electron) {
    return (process as any).defaultApp === true;
  }
  // If not electron, assume local dev for CLI usage
  return true;
}

const RAPIDAPI_HOST = "ai-music-analyst.p.rapidapi.com";


const MAX_AUDIO_FILE_SIZE = 20 * 1024 * 1024; // 20MB

function validateFilePath(filePath: string): string {
  const resolved = path.resolve(filePath);
  if (!path.isAbsolute(resolved)) {
    throw new Error("Invalid file path: must be absolute");
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!AUDIO_EXTENSIONS.includes(ext)) {
    throw new Error(
      `Invalid file type: ${ext}. Supported: ${AUDIO_EXTENSIONS.join(", ")}`
    );
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  return resolved;
}

async function validateFilePathAsync(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  if (!path.isAbsolute(resolved)) {
    throw new Error("Invalid file path: must be absolute");
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!AUDIO_EXTENSIONS.includes(ext)) {
    throw new Error(
      `Invalid file type: ${ext}. Supported: ${AUDIO_EXTENSIONS.join(", ")}`
    );
  }
  try {
    await fs.promises.access(resolved);
  } catch {
    throw new Error(`File not found: ${resolved}`);
  }
  return resolved;
}

function validateFileSize(filePath: string): void {
  const stats = fs.statSync(filePath);
  if (stats.size > MAX_AUDIO_FILE_SIZE) {
    throw new Error(
      `Audio file size (${stats.size}) exceeds maximum allowed (${MAX_AUDIO_FILE_SIZE})`
    );
  }
}

export async function analyzeSong(
  audioPath: string,
  prompt?: string
): Promise<AnalysisResult> {
  const resolved = validateFilePath(audioPath);
  validateFileSize(resolved);

  const audioBuffer = fs.readFileSync(resolved);
  const audioBlob = new Blob([audioBuffer]);
  const formData = new FormData();
  formData.append("audio", audioBlob, path.basename(resolved));
  if (prompt) {
    formData.append("prompt", prompt);
  }

  const isLocalDev = checkIsLocalDev();
  const { rapidApiKey, mockAnalysis, useLocalBackend } = getSettings();
  // Guard: mock mode is only honoured in dev builds, never in production.
  const useMock = isLocalDev && mockAnalysis;
  const useLocal = isLocalDev && useLocalBackend;
  const API_BASE_URL = useLocal ? "http://localhost:3000" : `https://${RAPIDAPI_HOST}`;

  if (!useLocal && !rapidApiKey) {
    throw new Error(
      "No RapidAPI key configured. Please add your key in Settings."
    );
  }

  const headers: Record<string, string> = {};
  if (!useLocal) {
    headers["x-rapidapi-host"] = RAPIDAPI_HOST;
    headers["x-rapidapi-key"] = rapidApiKey;
  }

  let apiUrl = `${API_BASE_URL}/analyze`;
  if (useMock) {
    // Route to the mock endpoint to avoid spending real API tokens during dev.
    apiUrl += `Mock`;
  }
  const maxRetries = 2;
  let attempt = 0;
  let lastError: Error | null = null;

  while (attempt <= maxRetries) {
    let response: Response;
    try {
      response = await fetch(apiUrl, {
        method: "POST",
        headers,
        body: formData,
      });
    } catch (err: any) {
      lastError = err;
      attempt++;
      // Wait before retrying (e.g. 2s, 4s)
      if (attempt <= maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      }
      continue;
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const errorMsg = `Backend request failed with status ${response.status}${
        body ? `: ${body}` : ""
      }`;
      lastError = new Error(errorMsg);
      const isRetryable = response.status === 429 || response.status >= 500;
      if (!isRetryable) {
        throw lastError; // Client errors (except 429) fail immediately
      }
      attempt++;
      // Wait before retrying (e.g. 2s, 4s)
      if (attempt <= maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      }
      continue;
    }

    return await response.json();
  }

  throw lastError || new Error("Backend request failed: Maximum retries reached");
}

export interface QuotaInfo {
  requestsRemaining?: number;
  requestsLimit?: number;
  requestsReset?: number;
  valid: boolean;
  message?: string;
}

export async function testApiKey(apiKey: string): Promise<QuotaInfo> {
  const isLocalDev = checkIsLocalDev();
  const { mockAnalysis, useLocalBackend } = getSettings();
  const useMock = isLocalDev && mockAnalysis;
  const useLocal = isLocalDev && useLocalBackend;
  const API_BASE_URL = useLocal ? "http://localhost:3000" : `https://${RAPIDAPI_HOST}`;
  
  if (!apiKey) {
    return { valid: false, message: "No API key provided." };
  }
  
  const headers: Record<string, string> = {
    "x-rapidapi-host": RAPIDAPI_HOST,
    "x-rapidapi-key": apiKey,
  };
  
  let apiUrl = `${API_BASE_URL}/analyze`;
  if (useMock) {
    apiUrl += `Mock`;
  }
  
  try {
    const response = await fetch(apiUrl, {
      method: "POST",
      headers,
    });
    
    if (response.status === 403) {
      const body = await response.json().catch(() => ({}));
      return { 
        valid: false, 
        message: body.message || "Invalid API key or not subscribed to the API." 
      };
    }
    
    const requestsLimit = response.headers.get("x-ratelimit-requests-limit");
    const requestsRemaining = response.headers.get("x-ratelimit-requests-remaining");
    const requestsReset = response.headers.get("x-ratelimit-requests-reset");
    
    return {
      valid: true,
      requestsLimit: requestsLimit ? parseInt(requestsLimit, 10) : undefined,
      requestsRemaining: requestsRemaining ? parseInt(requestsRemaining, 10) : undefined,
      requestsReset: requestsReset ? parseInt(requestsReset, 10) : undefined,
      message: "API key is valid."
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { valid: false, message: `Request failed: ${msg}` };
  }
}

const ID3V2_HEADER_SIZE = 10;
const ID3V2_FOOTER_SIZE = 10;
const ID3V2_FOOTER_FLAG = 0x10;

function isValidId3v2Header(header: Buffer): boolean {
  if (header.length < ID3V2_HEADER_SIZE) {
    return false;
  }
  if (header[0] !== 0x49 || header[1] !== 0x44 || header[2] !== 0x33) {
    return false;
  }
  if (
    (header[3] !== 0x02 && header[3] !== 0x03 && header[3] !== 0x04) ||
    header[4] !== 0x00
  ) {
    return false;
  }
  return ((header[6] | header[7] | header[8] | header[9]) & 0x80) === 0;
}

function decodeSynchsafeInt(buffer: Buffer, offset: number): number {
  return (
    ((buffer[offset] & 0x7f) << 21) |
    ((buffer[offset + 1] & 0x7f) << 14) |
    ((buffer[offset + 2] & 0x7f) << 7) |
    (buffer[offset + 3] & 0x7f)
  );
}

function encodeSynchsafeInt(size: number, target: Buffer, offset: number): void {
  target[offset] = (size >> 21) & 0x7f;
  target[offset + 1] = (size >> 14) & 0x7f;
  target[offset + 2] = (size >> 7) & 0x7f;
  target[offset + 3] = size & 0x7f;
}

async function readId3v2TagBuffer(filePath: string): Promise<Buffer | null> {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const header = Buffer.allocUnsafe(ID3V2_HEADER_SIZE);
    let headerBytesRead = 0;
    while (headerBytesRead < ID3V2_HEADER_SIZE) {
      const { bytesRead } = await handle.read(
        header,
        headerBytesRead,
        ID3V2_HEADER_SIZE - headerBytesRead,
        headerBytesRead
      );
      if (bytesRead === 0) {
        return null;
      }
      headerBytesRead += bytesRead;
    }

    if (!isValidId3v2Header(header)) {
      return null;
    }

    const version = header[3];
    const flags = header[5];
    const declaredBodySize = decodeSynchsafeInt(header, 6);
    const hasFooter = version === 4 && (flags & ID3V2_FOOTER_FLAG) !== 0;
    const declaredTotalSize =
      ID3V2_HEADER_SIZE + declaredBodySize + (hasFooter ? ID3V2_FOOTER_SIZE : 0);

    const stats = await handle.stat();
    const targetSize = Math.min(declaredTotalSize, stats.size);
    if (targetSize <= ID3V2_HEADER_SIZE) {
      if (declaredBodySize > 0) {
        encodeSynchsafeInt(0, header, 6);
      }
      return header;
    }

    const tagBuffer = Buffer.allocUnsafe(targetSize);
    header.copy(tagBuffer, 0, 0, ID3V2_HEADER_SIZE);

    let totalBytesRead = ID3V2_HEADER_SIZE;
    while (totalBytesRead < targetSize) {
      const { bytesRead } = await handle.read(
        tagBuffer,
        totalBytesRead,
        targetSize - totalBytesRead,
        totalBytesRead
      );
      if (bytesRead === 0) {
        break;
      }
      totalBytesRead += bytesRead;
    }

    const finalBuffer =
      totalBytesRead === targetSize ? tagBuffer : tagBuffer.subarray(0, totalBytesRead);
    const actualBodySize = Math.max(0, totalBytesRead - ID3V2_HEADER_SIZE);
    if (actualBodySize < declaredBodySize) {
      encodeSynchsafeInt(actualBodySize, finalBuffer, 6);
    }
    return finalBuffer;
  } finally {
    await handle.close();
  }
}

export async function readMetadata(audioPath: string): Promise<any> {
  const resolved = await validateFilePathAsync(audioPath);
  const tagBuffer = await readId3v2TagBuffer(resolved);
  if (!tagBuffer) {
    return NodeID3.Promise.read(Buffer.alloc(0));
  }
  return NodeID3.Promise.read(tagBuffer);
}

export async function readAnalysisFromFile(
  audioPath: string
): Promise<AnalysisResult | null> {
  const resolved = path.resolve(audioPath);
  const parsed = path.parse(resolved);
  const analysisFilename = path.join(
    parsed.dir,
    `${parsed.name}-analysis.json`
  );

  try {
    const analysisContent = await fs.promises.readFile(analysisFilename, "utf-8");
    return JSON.parse(analysisContent) as AnalysisResult;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function writeAnalysisToFile(
  audioPath: string,
  analysis: AnalysisResult
): Promise<string> {
  const resolved = validateFilePath(audioPath);
  const parsed = path.parse(resolved);
  const analysisFilename = path.join(
    parsed.dir,
    `${parsed.name}-analysis.json`
  );

  fs.writeFileSync(analysisFilename, JSON.stringify(analysis, null, 2));
  return analysisFilename;
}

export function transformAnalysisToMetadata(
  analysis: AnalysisResult,
  commentStrategy: CommentStrategy = "tags+summary"
): any {
  return transformToMetadata(analysis, commentStrategy);
}

export function mergeMetadata(
  existing: any,
  newMetadata: any,
  strategy: MergeStrategy = "keep-existing"
): any {
  return mergeMetadataFields(existing, newMetadata, strategy);
}

export interface WriteMetadataOptions {
  preMerged?: boolean;
}

export async function writeMetadata(
  audioPath: string,
  metadata: any,
  strategy: MergeStrategy = "keep-existing",
  options?: WriteMetadataOptions
): Promise<void> {
  const resolved = validateFilePath(audioPath);

  let tagsToWrite: Record<string, unknown>;

  if (options?.preMerged) {
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
      throw new Error("Pre-merged metadata must be a non-null object");
    }

    tagsToWrite = { ...metadata };

    if (tagsToWrite.userDefinedText && !Array.isArray(tagsToWrite.userDefinedText)) {
      tagsToWrite.userDefinedText = normalizeTXXXArray(tagsToWrite.userDefinedText);
    }
  } else {
    const existingTags = NodeID3.read(resolved);
    tagsToWrite = prepareMetadataForWriting(
      existingTags,
      metadata,
      strategy
    );
  }

  if (
    tagsToWrite.userDefinedText &&
    Array.isArray(tagsToWrite.userDefinedText) &&
    tagsToWrite.userDefinedText.length === 0
  ) {
    delete tagsToWrite.userDefinedText;
  }

  const success = NodeID3.write(tagsToWrite, resolved);

  if (!success) {
    throw new Error("Failed to write metadata to file");
  }
}

export async function findAudioFiles(dirPath: string): Promise<string[]> {
  const audioFiles: string[] = [];
  const resolvedPath = path.resolve(dirPath);

  async function walkDir(currentPath: string): Promise<void> {
    try {
      const entries = await fs.promises.readdir(currentPath, { withFileTypes: true });

      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;

        const fullPath = path.join(currentPath, entry.name);

        if (entry.isDirectory()) {
          await walkDir(fullPath);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (AUDIO_EXTENSIONS.includes(ext)) {
            audioFiles.push(fullPath);
          }
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`Could not read directory ${currentPath}: ${msg}`);
    }
  }

  await walkDir(resolvedPath);
  return audioFiles;
}

export async function expandPaths(paths: string[]): Promise<string[]> {
  const allFiles: string[] = [];
  for (const p of paths) {
    if (!p) continue;
    try {
      const resolved = path.resolve(p);
      let stats: fs.Stats;
      try {
        stats = await fs.promises.stat(resolved);
      } catch (statErr: unknown) {
        if ((statErr as NodeJS.ErrnoException)?.code === "ENOENT") {
          continue;
        }
        throw statErr;
      }

      if (stats.isDirectory()) {
        allFiles.push(...(await findAudioFiles(resolved)));
      } else if (stats.isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        if (AUDIO_EXTENSIONS.includes(ext)) {
          allFiles.push(resolved);
        }
      }
    } catch (err) {
      console.warn(`Failed to process path ${p}:`, err);
    }
  }
  return [...new Set(allFiles)]; // Remove duplicates
}
