import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  validateExternalUrl,
  assertTrustedSenderFrame,
  handleOpenExternal,
} from './openExternalValidation';

const RENDERER_INDEX_PATH = path.resolve('/app/.vite/renderer/main_window/index.html');
const RENDERER_FILE_URL = pathToFileURL(RENDERER_INDEX_PATH).href;
const DEV_SERVER_URL = 'http://localhost:5173';

describe('validateExternalUrl', () => {
  it('allows https://ai-music-tagger.web.app/ and #get-started', () => {
    assert.equal(
      validateExternalUrl('https://ai-music-tagger.web.app/'),
      'https://ai-music-tagger.web.app/',
    );
    assert.equal(
      validateExternalUrl('https://ai-music-tagger.web.app'),
      'https://ai-music-tagger.web.app/',
    );
    assert.equal(
      validateExternalUrl('https://ai-music-tagger.web.app/#get-started'),
      'https://ai-music-tagger.web.app/#get-started',
    );
    assert.equal(
      validateExternalUrl('HTTPS://AI-MUSIC-TAGGER.WEB.APP/#get-started'),
      'https://ai-music-tagger.web.app/#get-started',
    );
  });

  it('allows mailto:contact@steppschuh.net', () => {
    assert.equal(
      validateExternalUrl('mailto:contact@steppschuh.net'),
      'mailto:contact@steppschuh.net',
    );
    assert.equal(
      validateExternalUrl('MAILTO:CONTACT@STEPPSCHUH.NET'),
      'mailto:contact@steppschuh.net',
    );
  });

  it('rejects disallowed schemes including file:, smb:, javascript:, http:, and custom schemes', () => {
    const blockedUrls = [
      'file:///tmp/canary-open-external.txt',
      'FILE:///tmp/canary-open-external.txt',
      'custom-scheme:canary',
      'smb://attacker.example/share',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://ai-music-tagger.web.app/',
      'http://ai-music-tagger.web.app/#get-started',
    ];

    for (const input of blockedUrls) {
      assert.throws(() => validateExternalUrl(input), {
        message: /Blocked external URL/,
      });
    }
  });

  it('rejects authority tricks, lookalike hosts, extra paths, queries, and other mailto targets', () => {
    const blockedUrls = [
      'https://ai-music-tagger.web.app.evil.com/#get-started',
      'https://evil.com/@ai-music-tagger.web.app/',
      'https://user:pass@ai-music-tagger.web.app/#get-started',
      'https://ai-music-tagger.web.app/other-page',
      'https://ai-music-tagger.web.app/?redirect=https://evil.com',
      'https://ai-music-tagger.web.app/#other-fragment',
      'mailto:attacker@example.com',
      'mailto:contact@steppschuh.net?attach=/etc/passwd',
      'mailto:contact@steppschuh.net#extra',
      'mailto://contact@steppschuh.net',
    ];

    for (const input of blockedUrls) {
      assert.throws(() => validateExternalUrl(input), {
        message: /Blocked external URL/,
      });
    }
  });

  it('rejects malformed URLs and non-string inputs', () => {
    const malformedInputs = ['', '   ', 'not-a-url', '://missing-scheme', 'https://'];
    for (const input of malformedInputs) {
      assert.throws(() => validateExternalUrl(input), {
        message: /Invalid external URL/,
      });
    }

    const nonStringInputs: unknown[] = [
      null,
      undefined,
      123,
      true,
      {},
      ['https://ai-music-tagger.web.app/'],
    ];
    for (const input of nonStringInputs) {
      assert.throws(() => validateExternalUrl(input), {
        message: /Invalid external URL/,
      });
    }
  });
});

describe('assertTrustedSenderFrame', () => {
  it('allows the packaged file: renderer page with or without hash routes', () => {
    assert.doesNotThrow(() =>
      assertTrustedSenderFrame(
        { url: RENDERER_FILE_URL },
        { rendererIndexPath: RENDERER_INDEX_PATH },
      ),
    );
    assert.doesNotThrow(() =>
      assertTrustedSenderFrame(
        { url: `${RENDERER_FILE_URL}#/` },
        { rendererIndexPath: RENDERER_INDEX_PATH },
      ),
    );
  });

  it('allows the configured Vite dev server origin', () => {
    assert.doesNotThrow(() =>
      assertTrustedSenderFrame(
        { url: `${DEV_SERVER_URL}/#/` },
        { devServerUrl: DEV_SERVER_URL, rendererIndexPath: RENDERER_INDEX_PATH },
      ),
    );
  });

  it('rejects untrusted origins, arbitrary file: URLs, and missing or malformed frames', () => {
    const untrustedFrames = [
      null,
      undefined,
      {},
      { url: '' },
      { url: 'not-a-url' },
      { url: 'https://untrusted.example/' },
      { url: 'file:///tmp/evil.html' },
      { url: 'file://attacker.example/app/.vite/renderer/main_window/index.html' },
      { url: `${DEV_SERVER_URL}/` }, // rejected when devServerUrl is not configured
    ];

    for (const frame of untrustedFrames) {
      assert.throws(
        () =>
          assertTrustedSenderFrame(frame, {
            rendererIndexPath: RENDERER_INDEX_PATH,
          }),
        { message: /Unauthorized IPC sender frame/ },
      );
    }
  });
});

describe('handleOpenExternal', () => {
  it('opens allowlisted URLs for trusted renderer frames', async () => {
    const opened: string[] = [];
    const mockOpenExternal = async (validatedUrl: string) => {
      opened.push(validatedUrl);
    };

    const trustedEvent = { senderFrame: { url: `${RENDERER_FILE_URL}#/` } };
    const options = { rendererIndexPath: RENDERER_INDEX_PATH };

    await handleOpenExternal(
      trustedEvent,
      'https://ai-music-tagger.web.app/#get-started',
      options,
      mockOpenExternal,
    );
    await handleOpenExternal(
      trustedEvent,
      'mailto:contact@steppschuh.net',
      options,
      mockOpenExternal,
    );

    assert.deepEqual(opened, [
      'https://ai-music-tagger.web.app/#get-started',
      'mailto:contact@steppschuh.net',
    ]);
  });

  it('rejects disallowed URLs and untrusted sender frames before openExternal runs', async () => {
    let called = false;
    const mockOpenExternal = async () => {
      called = true;
    };

    const options = { rendererIndexPath: RENDERER_INDEX_PATH };

    // Exact verification check from task specification:
    const fakeEvent = { senderFrame: { url: 'https://untrusted.example/' } };
    for (const input of ['file:///tmp/canary-open-external.txt', 'custom-scheme:canary']) {
      await assert.rejects(() =>
        handleOpenExternal(fakeEvent, input, options, mockOpenExternal),
      );
    }

    // Untrusted sender even with allowlisted URL:
    await assert.rejects(() =>
      handleOpenExternal(
        fakeEvent,
        'https://ai-music-tagger.web.app/#get-started',
        options,
        mockOpenExternal,
      ),
    );

    // Trusted sender with disallowed/malformed/non-string inputs:
    const trustedEvent = { senderFrame: { url: RENDERER_FILE_URL } };
    for (const input of [
      'file:///tmp/canary-open-external.txt',
      'custom-scheme:canary',
      'not-a-url',
      null,
      123,
    ]) {
      await assert.rejects(() =>
        handleOpenExternal(trustedEvent, input, options, mockOpenExternal),
      );
    }

    assert.equal(called, false);
  });
});
