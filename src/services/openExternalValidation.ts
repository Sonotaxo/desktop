import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ALLOWED_HTTPS_ORIGIN = 'https://ai-music-tagger.web.app';
const ALLOWED_HTTPS_HASHES = new Set(['', '#get-started']);
const ALLOWED_MAILTO_ADDRESS = 'contact@steppschuh.net';

export interface SenderFrameLike {
  url?: unknown;
}

export interface OpenExternalEventLike {
  senderFrame?: SenderFrameLike | null;
}

export interface TrustedSenderOptions {
  devServerUrl?: string;
  rendererIndexPath: string;
  platform?: NodeJS.Platform;
}

/**
 * Validates and normalizes an external URL against the explicit allowlist.
 * Only allows:
 *   - https://ai-music-tagger.web.app/ (and #get-started)
 *   - mailto:contact@steppschuh.net
 */
export function validateExternalUrl(url: unknown): string {
  if (typeof url !== 'string') {
    throw new Error('Invalid external URL: expected a string');
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid external URL: malformed URL');
  }

  if (parsed.protocol === 'https:') {
    if (
      parsed.origin === ALLOWED_HTTPS_ORIGIN &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.pathname === '/' &&
      parsed.search === '' &&
      ALLOWED_HTTPS_HASHES.has(parsed.hash)
    ) {
      return parsed.href;
    }
    throw new Error(`Blocked external URL: destination "${parsed.origin}" is not allowlisted`);
  }

  if (parsed.protocol === 'mailto:') {
    if (
      parsed.host === '' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.search === '' &&
      parsed.hash === '' &&
      parsed.pathname.toLowerCase() === ALLOWED_MAILTO_ADDRESS
    ) {
      return `mailto:${ALLOWED_MAILTO_ADDRESS}`;
    }
    throw new Error('Blocked external URL: mailto destination is not allowlisted');
  }

  throw new Error(`Blocked external URL: scheme "${parsed.protocol}" is not allowed`);
}

/**
 * Verifies that the IPC sender frame matches either the app's packaged file:
 * renderer page or the configured Vite dev server origin.
 */
export function assertTrustedSenderFrame(
  senderFrame: SenderFrameLike | null | undefined,
  options: TrustedSenderOptions,
): void {
  if (!senderFrame || typeof senderFrame.url !== 'string' || senderFrame.url.trim() === '') {
    throw new Error('Unauthorized IPC sender frame: missing frame URL');
  }

  let senderUrl: URL;
  try {
    senderUrl = new URL(senderFrame.url);
  } catch {
    throw new Error('Unauthorized IPC sender frame: malformed frame URL');
  }

  if (options.devServerUrl) {
    try {
      const devUrl = new URL(options.devServerUrl);
      if (
        (devUrl.protocol === 'http:' || devUrl.protocol === 'https:') &&
        senderUrl.origin === devUrl.origin
      ) {
        return;
      }
    } catch {
      // Ignore malformed devServerUrl and fall through to file: check
    }
  }

  if (senderUrl.protocol === 'file:' && senderUrl.host === '') {
    try {
      const cleanFileUrl = new URL(senderUrl.href);
      cleanFileUrl.search = '';
      cleanFileUrl.hash = '';
      const senderFilePath = path.resolve(fileURLToPath(cleanFileUrl));
      const expectedFilePath = path.resolve(options.rendererIndexPath);
      const isWin = (options.platform ?? process.platform) === 'win32';
      const matches = isWin
        ? senderFilePath.toLowerCase() === expectedFilePath.toLowerCase()
        : senderFilePath === expectedFilePath;

      if (matches) {
        return;
      }
    } catch {
      // Fall through to throw unauthorized error
    }
  }

  throw new Error('Unauthorized IPC sender frame');
}

/**
 * Validates both the IPC sender frame and the target external URL before
 * invoking the provided openExternal implementation.
 */
export async function handleOpenExternal(
  event: OpenExternalEventLike | null | undefined,
  url: unknown,
  options: TrustedSenderOptions,
  openExternal: (validatedUrl: string) => Promise<void>,
): Promise<void> {
  assertTrustedSenderFrame(event?.senderFrame, options);
  const validatedUrl = validateExternalUrl(url);
  return openExternal(validatedUrl);
}
