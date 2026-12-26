const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const NodeID3 = require("node-id3");
const svc = require("../src/services/musicTaggerService.js");

const FIXTURE_MP3 = path.resolve(
  __dirname,
  "../cli-tool/public/audio/Perfekte Welle (SARIAN Remix).mp3"
);

function createTempDir(prefix = "sonotaxo-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("findAudioFiles walks nested directories asynchronously, skips dotfiles, filters extensions, and warns on unreadable dirs", async () => {
  const tmpDir = createTempDir();
  try {
    const nested = path.join(tmpDir, "sub", "deep");
    const hiddenDir = path.join(tmpDir, ".hidden");
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(hiddenDir, { recursive: true });

    const rootMp3 = path.join(tmpDir, "a.mp3");
    const nestedFlac = path.join(nested, "b.FLAC");
    const hiddenMp3 = path.join(hiddenDir, "secret.mp3");
    const dotMp3 = path.join(tmpDir, ".dot.mp3");
    const txtFile = path.join(tmpDir, "notes.txt");

    fs.copyFileSync(FIXTURE_MP3, rootMp3);
    fs.writeFileSync(nestedFlac, "dummy");
    fs.writeFileSync(hiddenMp3, "dummy");
    fs.writeFileSync(dotMp3, "dummy");
    fs.writeFileSync(txtFile, "hello");

    const found = await svc.findAudioFiles(tmpDir);
    assert.deepEqual(found.sort(), [rootMp3, nestedFlac].sort());

    // Non-existent directory should warn and return []
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const missingResult = await svc.findAudioFiles(path.join(tmpDir, "does-not-exist"));
      assert.deepEqual(missingResult, []);
      assert.ok(
        warnings.some((w) => w.includes("Could not read directory")),
        "Expected warning for unreadable/missing directory"
      );
    } finally {
      console.warn = origWarn;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("expandPaths handles directories, audio files, unsupported files, missing paths, and deduplication", async () => {
  const tmpDir = createTempDir();
  try {
    const dirA = path.join(tmpDir, "dirA");
    fs.mkdirSync(dirA, { recursive: true });
    const track1 = path.join(dirA, "track1.mp3");
    const track2 = path.join(tmpDir, "track2.wav");
    const textFile = path.join(tmpDir, "readme.txt");
    const missingFile = path.join(tmpDir, "missing.mp3");

    fs.copyFileSync(FIXTURE_MP3, track1);
    fs.writeFileSync(track2, "wav");
    fs.writeFileSync(textFile, "txt");

    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const expanded = await svc.expandPaths([
        "",
        dirA,
        track1, // duplicate of file inside dirA
        track2,
        textFile,
        missingFile, // should silently skip without warning
      ]);
      assert.deepEqual(expanded, [track1, track2]);
      assert.equal(warnings.length, 0, "Missing dropped paths should be skipped silently");
    } finally {
      console.warn = origWarn;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("readAnalysisFromFile returns parsed JSON, null on ENOENT, and propagates JSON parse errors", async () => {
  const tmpDir = createTempDir();
  try {
    const trackWithValid = path.join(tmpDir, "valid.mp3");
    const trackWithoutSidecar = path.join(tmpDir, "no-sidecar.mp3");
    const trackWithBadJson = path.join(tmpDir, "bad.mp3");

    fs.writeFileSync(path.join(tmpDir, "valid-analysis.json"), JSON.stringify({ schemaVersion: 20 }));
    fs.writeFileSync(path.join(tmpDir, "bad-analysis.json"), "{ invalid json");

    const valid = await svc.readAnalysisFromFile(trackWithValid);
    assert.deepEqual(valid, { schemaVersion: 20 });

    const missing = await svc.readAnalysisFromFile(trackWithoutSidecar);
    assert.equal(missing, null);

    await assert.rejects(() => svc.readAnalysisFromFile(trackWithBadJson), SyntaxError);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("readMetadata validates file extension and existence asynchronously and reads ID3 tags", async () => {
  const tmpDir = createTempDir();
  try {
    const track = path.join(tmpDir, "tagged.mp3");
    fs.copyFileSync(FIXTURE_MP3, track);
    NodeID3.update({ encodedBy: "AI Music Tagger" }, track);

    const tags = await svc.readMetadata(track);
    assert.equal(tags.encodedBy, "AI Music Tagger");

    await assert.rejects(
      () => svc.readMetadata(path.join(tmpDir, "not-audio.txt")),
      /Invalid file type: \.txt/
    );

    await assert.rejects(
      () => svc.readMetadata(path.join(tmpDir, "missing.mp3")),
      /File not found:/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("hasBeenAnalyzed and checkHasBeenAnalyzedBatch handle sidecar, ID3 markers, untagged, and missing files while preserving order", async () => {
  const tmpDir = createTempDir();
  try {
    const sidecarTrack = path.join(tmpDir, "01-sidecar.mp3");
    const encodedByTrack = path.join(tmpDir, "02-encoded-by.mp3");
    const schemaVersionTrack = path.join(tmpDir, "03-schema-txxx.mp3");
    const untaggedTrack = path.join(tmpDir, "04-untagged.mp3");
    const missingTrack = path.join(tmpDir, "05-missing.mp3");

    fs.copyFileSync(FIXTURE_MP3, sidecarTrack);
    fs.writeFileSync(
      path.join(tmpDir, "01-sidecar-analysis.json"),
      JSON.stringify({ schemaVersion: 20 })
    );

    fs.copyFileSync(FIXTURE_MP3, encodedByTrack);
    NodeID3.removeTags(encodedByTrack);
    NodeID3.write({ encodedBy: "AI Music Tagger" }, encodedByTrack);

    fs.copyFileSync(FIXTURE_MP3, schemaVersionTrack);
    NodeID3.removeTags(schemaVersionTrack);
    NodeID3.write(
      { userDefinedText: [{ description: "Schema Version", value: "20" }] },
      schemaVersionTrack
    );

    fs.copyFileSync(FIXTURE_MP3, untaggedTrack);
    NodeID3.removeTags(untaggedTrack);

    // Individual checks
    assert.equal(await svc.hasBeenAnalyzed(sidecarTrack), true);
    assert.equal(await svc.hasBeenAnalyzed(encodedByTrack), true);
    assert.equal(await svc.hasBeenAnalyzed(schemaVersionTrack), true);
    assert.equal(await svc.hasBeenAnalyzed(untaggedTrack), false);
    assert.equal(await svc.hasBeenAnalyzed(missingTrack), false);

    // Batch check preserves input order
    const inputOrder = [
      missingTrack,
      sidecarTrack,
      untaggedTrack,
      schemaVersionTrack,
      encodedByTrack,
    ];
    const batchResults = await svc.checkHasBeenAnalyzedBatch(inputOrder, 2);
    assert.deepEqual(batchResults, [
      { path: missingTrack, isAnalyzed: false },
      { path: sidecarTrack, isAnalyzed: true },
      { path: untaggedTrack, isAnalyzed: false },
      { path: schemaVersionTrack, isAnalyzed: true },
      { path: encodedByTrack, isAnalyzed: true },
    ]);

    // Empty batch returns []
    assert.deepEqual(await svc.checkHasBeenAnalyzedBatch([]), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkHasBeenAnalyzedBatch bounds concurrent fs.promises.readFile operations to the configured limit", async () => {
  const tmpDir = createTempDir();
  try {
    const paths = [];
    for (let i = 0; i < 20; i++) {
      const dest = path.join(tmpDir, `track-${String(i).padStart(2, "0")}.mp3`);
      fs.writeFileSync(
        path.join(tmpDir, `track-${String(i).padStart(2, "0")}-analysis.json`),
        JSON.stringify({ schemaVersion: 20 })
      );
      paths.push(dest);
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const origReadFile = fs.promises.readFile;
    fs.promises.readFile = async (...args) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 5));
      try {
        return await origReadFile.apply(fs.promises, args);
      } finally {
        inFlight--;
      }
    };

    try {
      const results = await svc.checkHasBeenAnalyzedBatch(paths, 4);
      assert.equal(results.length, 20);
      assert.ok(results.every((r) => r.isAnalyzed));
      assert.ok(maxInFlight <= 4, `Expected max in-flight <= 4, got ${maxInFlight}`);
      assert.ok(maxInFlight > 1, `Expected concurrent execution (> 1), got ${maxInFlight}`);
    } finally {
      fs.promises.readFile = origReadFile;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("batch scanning keeps event loop responsive (fails if sync fs.readFileSync or NodeID3.read is reintroduced)", async () => {
  const tmpDir = createTempDir();
  try {
    const paths = [];
    for (let i = 0; i < 40; i++) {
      const dest = path.join(tmpDir, `track-${String(i).padStart(2, "0")}.mp3`);
      fs.copyFileSync(FIXTURE_MP3, dest);
      if (i % 2 === 0) {
        fs.writeFileSync(
          path.join(tmpDir, `track-${String(i).padStart(2, "0")}-analysis.json`),
          JSON.stringify({ schemaVersion: 20 })
        );
      } else {
        NodeID3.update({ encodedBy: "AI Music Tagger" }, dest);
      }
      paths.push(dest);
    }

    // Spy on sync fs/NodeID3 methods to guarantee none are invoked during scan/batch check
    let syncCalls = 0;
    const origReadFileSync = fs.readFileSync;
    const origReaddirSync = fs.readdirSync;
    const origStatSync = fs.statSync;
    const origExistsSync = fs.existsSync;
    const origNodeId3Read = NodeID3.read;

    fs.readFileSync = (...args) => {
      syncCalls++;
      return origReadFileSync.apply(fs, args);
    };
    fs.readdirSync = (...args) => {
      syncCalls++;
      return origReaddirSync.apply(fs, args);
    };
    fs.statSync = (...args) => {
      syncCalls++;
      return origStatSync.apply(fs, args);
    };
    fs.existsSync = (...args) => {
      syncCalls++;
      return origExistsSync.apply(fs, args);
    };
    NodeID3.read = (...args) => {
      syncCalls++;
      return origNodeId3Read.apply(NodeID3, args);
    };

    let timerTicks = 0;
    let maxLagMs = 0;
    let lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const lag = Math.max(0, now - lastTick - 1);
      if (lag > maxLagMs) maxLagMs = lag;
      timerTicks++;
      lastTick = now;
    }, 1);

    try {
      const found = await svc.findAudioFiles(tmpDir);
      assert.equal(found.length, 40);
      const statuses = await svc.checkHasBeenAnalyzedBatch(found);
      assert.equal(statuses.length, 40);
      assert.equal(statuses.filter((s) => s.isAnalyzed).length, 40);
    } finally {
      clearInterval(timer);
      fs.readFileSync = origReadFileSync;
      fs.readdirSync = origReaddirSync;
      fs.statSync = origStatSync;
      fs.existsSync = origExistsSync;
      NodeID3.read = origNodeId3Read;
    }

    assert.equal(syncCalls, 0, "Expected zero synchronous fs/NodeID3 calls during async scan and batch check");
    assert.ok(timerTicks > 0, `Expected event-loop timer to tick during batch scan, got ${timerTicks} ticks`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("analyzeSong activates shared HTTP 429 cooldown window before peer workers dispatch subsequent requests", async () => {
  const tmpDir = createTempDir();
  const origFetch = global.fetch;
  svc.resetRateLimitCooldown();

  try {
    const track1 = path.join(tmpDir, "track-1.mp3");
    const track2 = path.join(tmpDir, "track-2.mp3");
    fs.copyFileSync(FIXTURE_MP3, track1);
    fs.copyFileSync(FIXTURE_MP3, track2);

    const callTimestamps = [];
    let callCount = 0;

    global.fetch = async () => {
      const now = Date.now();
      callCount++;
      callTimestamps.push(now);

      if (callCount === 1) {
        return {
          ok: false,
          status: 429,
          text: async () => "Too Many Requests",
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ schemaVersion: 20, summary: `ok-${callCount}` }),
      };
    };

    const firstStart = Date.now();
    const p1 = svc.analyzeSong(track1);

    // Wait briefly so track1 hits 429 and sets the 2000ms shared cooldown window
    await new Promise((r) => setTimeout(r, 50));
    const p2 = svc.analyzeSong(track2);

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.schemaVersion, 20);
    assert.equal(r2.schemaVersion, 20);
    assert.equal(callTimestamps.length, 3, "Expected 1 initial 429 + 1 retry + 1 peer request");

    // Both the peer worker (call 2) and retry (call 3) must wait for the ~2000ms cooldown
    const first429At = callTimestamps[0];
    assert.ok(
      callTimestamps[1] - first429At >= 1850,
      `Expected peer request to wait for 429 cooldown (>=1850ms), got ${callTimestamps[1] - first429At}ms`
    );
    assert.ok(
      callTimestamps[2] - first429At >= 1850,
      `Expected retry request to wait for 429 cooldown (>=1850ms), got ${callTimestamps[2] - first429At}ms`
    );
    assert.ok(Date.now() - firstStart >= 1850);
  } finally {
    global.fetch = origFetch;
    svc.resetRateLimitCooldown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("analyzeSong fails immediately on non-429 4xx errors without retry or cooldown", async () => {
  const tmpDir = createTempDir();
  const origFetch = global.fetch;
  svc.resetRateLimitCooldown();

  try {
    const track = path.join(tmpDir, "bad-request.mp3");
    fs.copyFileSync(FIXTURE_MP3, track);

    let fetchCalls = 0;
    global.fetch = async () => {
      fetchCalls++;
      return {
        ok: false,
        status: 400,
        text: async () => "Bad Request",
      };
    };

    const start = performance.now();
    await assert.rejects(
      () => svc.analyzeSong(track),
      /Backend request failed with status 400: Bad Request/
    );
    const elapsed = performance.now() - start;

    assert.equal(fetchCalls, 1, "Non-429 4xx error must not be retried");
    assert.ok(elapsed < 500, `Expected immediate failure, took ${elapsed}ms`);
  } finally {
    global.fetch = origFetch;
    svc.resetRateLimitCooldown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("regression: 6-track mocked analyzeSong batch completes in less than 50% of sequential wall-clock time", async () => {
  const { runWithConcurrency, DEFAULT_BATCH_CONCURRENCY } = require("../src/shared/batchRunner.js");
  const tmpDir = createTempDir();
  const origFetch = global.fetch;
  svc.resetRateLimitCooldown();

  try {
    const tracks = [];
    for (let i = 0; i < 6; i++) {
      const dest = path.join(tmpDir, `batch-${i}.mp3`);
      fs.copyFileSync(FIXTURE_MP3, dest);
      tracks.push(dest);
    }

    global.fetch = async () => {
      await new Promise((r) => setTimeout(r, 80));
      return {
        ok: true,
        status: 200,
        json: async () => ({ schemaVersion: 20, summary: "mock" }),
      };
    };

    const seqStart = performance.now();
    await runWithConcurrency(tracks, 1, async (t) => svc.analyzeSong(t));
    const seqMs = performance.now() - seqStart;

    const concStart = performance.now();
    await runWithConcurrency(tracks, DEFAULT_BATCH_CONCURRENCY, async (t) => svc.analyzeSong(t));
    const concMs = performance.now() - concStart;

    assert.ok(
      concMs < seqMs * 0.5,
      `Expected concurrent batch (${concMs.toFixed(1)}ms) to be < 50% of sequential (${seqMs.toFixed(1)}ms)`
    );
  } finally {
    global.fetch = origFetch;
    svc.resetRateLimitCooldown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
