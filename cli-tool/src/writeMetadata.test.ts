import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import { createRequire } from "module";
import type { PathOrFileDescriptor } from "fs";
import * as os from "os";
import * as path from "path";
import type { MergeStrategy } from "../../src/shared/types.js";

const require = createRequire(import.meta.url);
const fs: typeof import("fs") = require("fs");

jest.mock("electron", () => ({ app: null }), { virtual: true });
jest.unstable_mockModule("electron", () => ({ app: null }));

const {
  readMetadata,
  writeMetadata,
  readAnalysisFromFile,
  transformAnalysisToMetadata,
  mergeMetadata,
} = await import("../../src/services/musicTaggerService.js");
const {
  normalizeMetadataForComparison,
} = await import("../../src/services/id3MetadataHelpers.js");

const FIXTURE_DIR = path.resolve(
  process.cwd(),
  "public",
  "audio"
);
const FIXTURE_MP3 = path.join(
  FIXTURE_DIR,
  "Perfekte Welle (SARIAN Remix).mp3"
);
const FIXTURE_ANALYSIS = path.join(
  FIXTURE_DIR,
  "Perfekte Welle (SARIAN Remix)-analysis.json"
);

describe("writeMetadata preMerged optimization", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "write-metadata-test-"));
  });

  afterEach(() => {
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  function copyFixture(namePrefix: string): string {
    const mp3Path = path.join(tempDir, `${namePrefix}.mp3`);
    const analysisPath = path.join(tempDir, `${namePrefix}-analysis.json`);
    fs.copyFileSync(FIXTURE_MP3, mp3Path);
    fs.copyFileSync(FIXTURE_ANALYSIS, analysisPath);
    return mp3Path;
  }

  it.each<MergeStrategy>(["overwrite", "keep-existing", "combine"])(
    "produces identical ID3 tags with { preMerged: true } for strategy '%s'",
    async (strategy) => {
      const baselineFile = copyFixture(`baseline-${strategy}`);
      const preMergedFile = copyFixture(`premerged-${strategy}`);

      const analysis = await readAnalysisFromFile(baselineFile);
      expect(analysis).not.toBeNull();
      if (!analysis) throw new Error("Expected analysis fixture");

      const newMetadata = transformAnalysisToMetadata(analysis, "tags+summary");

      // Baseline: standard read-and-merge inside writeMetadata
      const baselineExisting = await readMetadata(baselineFile);
      const baselineMerged = mergeMetadata(
        baselineExisting,
        newMetadata,
        strategy
      );
      await writeMetadata(baselineFile, baselineMerged, strategy);

      // Optimized: skip redundant read and merge via { preMerged: true }
      const preMergedExisting = await readMetadata(preMergedFile);
      const preMerged = mergeMetadata(preMergedExisting, newMetadata, strategy);
      await writeMetadata(preMergedFile, preMerged, strategy, {
        preMerged: true,
      });

      const baselineResult = normalizeMetadataForComparison(
        await readMetadata(baselineFile)
      );
      const preMergedResult = normalizeMetadataForComparison(
        await readMetadata(preMergedFile)
      );

      expect(preMergedResult).toEqual(baselineResult);
    }
  );

  it("still reads existing tags and merges when options are omitted or preMerged is false (Electron IPC path)", async () => {
    const defaultFile = copyFixture("ipc-default");
    const explicitFalseFile = copyFixture("ipc-false");

    const originalTags = await readMetadata(defaultFile);
    expect(originalTags.title).toBeTruthy();

    const partialUpdate = {
      genre: "Electronic",
      bpm: "128",
    };

    await writeMetadata(defaultFile, partialUpdate, "keep-existing");
    await writeMetadata(explicitFalseFile, partialUpdate, "keep-existing", {
      preMerged: false,
    });

    const afterDefault = await readMetadata(defaultFile);
    const afterFalse = await readMetadata(explicitFalseFile);

    // Existing tags must be preserved by the internal read + merge
    expect(afterDefault.title).toEqual(originalTags.title);
    expect(afterDefault.artist).toEqual(originalTags.artist);
    expect(normalizeMetadataForComparison(afterFalse)).toEqual(
      normalizeMetadataForComparison(afterDefault)
    );
  });

  it("does not mutate caller metadata when deleting empty userDefinedText with { preMerged: true }", async () => {
    const mp3File = copyFixture("no-mutate");
    const existing = await readMetadata(mp3File);
    const callerMetadata: Record<string, unknown> = {
      ...existing,
      userDefinedText: [],
    };

    await writeMetadata(mp3File, callerMetadata, "keep-existing", {
      preMerged: true,
    });

    // Caller's object still has its userDefinedText property intact
    expect(callerMetadata.userDefinedText).toEqual([]);
  });

  it("normalizes non-array userDefinedText when { preMerged: true } without mutating caller object", async () => {
    const mp3File = copyFixture("non-array-txxx");
    const existing = await readMetadata(mp3File);
    const nonArrayValue = { description: "Custom", value: "InvalidShape" };
    const callerMetadata: Record<string, unknown> = {
      ...existing,
      userDefinedText: nonArrayValue,
    };

    await expect(
      writeMetadata(mp3File, callerMetadata, "keep-existing", {
        preMerged: true,
      })
    ).resolves.toBeUndefined();

    expect(callerMetadata.userDefinedText).toBe(nonArrayValue);
  });

  it("throws a validation error when metadata is null or undefined with { preMerged: true }", async () => {
    const mp3File = copyFixture("invalid-metadata");

    await expect(
      writeMetadata(mp3File, null, "keep-existing", { preMerged: true })
    ).rejects.toThrow("Pre-merged metadata must be a non-null object");

    await expect(
      writeMetadata(mp3File, undefined, "keep-existing", { preMerged: true })
    ).rejects.toThrow("Pre-merged metadata must be a non-null object");
  });

  it("performs at most 2 full-file fs.readFileSync calls and 1 write for the CLI MP3 update flow", async () => {
    const mp3File = copyFixture("io-regression");
    const fileSize = fs.statSync(mp3File).size;
    const analysis = await readAnalysisFromFile(mp3File);
    expect(analysis).not.toBeNull();
    if (!analysis) throw new Error("Expected analysis fixture");

    let mp3ReadCalls = 0;
    let mp3ReadBytes = 0;
    let mp3WriteCalls = 0;

    const origReadFileSync = fs.readFileSync;
    const origWriteFileSync = fs.writeFileSync;

    (fs as any).readFileSync = function (
      filePath: PathOrFileDescriptor,
      ...rest: unknown[]
    ) {
      const result = (origReadFileSync as Function).call(
        this,
        filePath,
        ...rest
      );
      if (typeof filePath === "string" && path.resolve(filePath) === mp3File) {
        mp3ReadCalls += 1;
        mp3ReadBytes += Buffer.isBuffer(result)
          ? result.length
          : Buffer.byteLength(String(result));
      }
      return result;
    };

    (fs as any).writeFileSync = function (
      filePath: PathOrFileDescriptor,
      ...rest: unknown[]
    ) {
      if (typeof filePath === "string" && path.resolve(filePath) === mp3File) {
        mp3WriteCalls += 1;
      }
      return (origWriteFileSync as Function).call(this, filePath, ...rest);
    };

    try {
      const existingMetadata = await readMetadata(mp3File);
      const newMetadata = transformAnalysisToMetadata(analysis, "tags+summary");
      const mergedMetadata = mergeMetadata(
        existingMetadata,
        newMetadata,
        "keep-existing"
      );
      await writeMetadata(mp3File, mergedMetadata, "keep-existing", {
        preMerged: true,
      });
    } finally {
      (fs as any).readFileSync = origReadFileSync;
      (fs as any).writeFileSync = origWriteFileSync;
    }

    // 1 read in readMetadata + 1 internal read inside NodeID3.write
    expect(mp3ReadCalls).toBe(2);
    expect(mp3WriteCalls).toBe(1);
    expect(mp3ReadBytes).toBeLessThan(3 * fileSize);
  });
});
