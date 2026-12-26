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

function encodeSynchsafe(size) {
  return Buffer.from([
    (size >> 21) & 0x7f,
    (size >> 14) & 0x7f,
    (size >> 7) & 0x7f,
    size & 0x7f,
  ]);
}

function buildTextFrame(frameId, text, version = 3) {
  const payload = Buffer.concat([Buffer.from([0x03]), Buffer.from(text, "utf8")]);
  const header = Buffer.alloc(10);
  header.write(frameId, 0, 4, "ascii");
  if (version === 4) {
    encodeSynchsafe(payload.length).copy(header, 4);
  } else {
    header.writeUInt32BE(payload.length, 4);
  }
  return Buffer.concat([header, payload]);
}

test("readMetadata matches NodeID3.Promise.read on tagged MP3s including TXXX and comment frames", async () => {
  const tmpDir = createTempDir();
  try {
    const fixtureCopy = path.join(tmpDir, "fixture.mp3");
    fs.copyFileSync(FIXTURE_MP3, fixtureCopy);

    const [actualFixture, expectedFixture] = await Promise.all([
      svc.readMetadata(fixtureCopy),
      NodeID3.Promise.read(fixtureCopy),
    ]);
    assert.deepEqual(actualFixture, expectedFixture);

    const enriched = path.join(tmpDir, "enriched.mp3");
    fs.copyFileSync(FIXTURE_MP3, enriched);
    NodeID3.update(
      {
        title: "Parity Track",
        artist: "Sonotaxo Test",
        encodedBy: "AI Music Tagger",
        comment: { language: "eng", text: "#techno #peak-time" },
        userDefinedText: [
          { description: "Schema Version", value: "20" },
          { description: "Energy", value: "8" },
        ],
      },
      enriched
    );

    const [actualEnriched, expectedEnriched] = await Promise.all([
      svc.readMetadata(enriched),
      NodeID3.Promise.read(enriched),
    ]);
    assert.deepEqual(actualEnriched, expectedEnriched);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("readMetadata handles ID3v2.3 extended headers and ID3v2.4 footer flags identically to NodeID3", async () => {
  const tmpDir = createTempDir();
  try {
    // ID3v2.3 with extended header flag (0x40): 4-byte ext header size (6) + 6 bytes payload
    const extHeader = Buffer.alloc(10);
    extHeader.writeUInt32BE(6, 0);
    const v23Frame = buildTextFrame("TIT2", "Extended Header Title", 3);
    const v23Body = Buffer.concat([extHeader, v23Frame]);
    const v23Header = Buffer.concat([
      Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x40]),
      encodeSynchsafe(v23Body.length),
    ]);
    const audioTail = Buffer.alloc(64 * 1024, 0xaa);
    const v23Path = path.join(tmpDir, "v23-ext.mp3");
    fs.writeFileSync(v23Path, Buffer.concat([v23Header, v23Body, audioTail]));

    const [actualV23, expectedV23] = await Promise.all([
      svc.readMetadata(v23Path),
      NodeID3.Promise.read(v23Path),
    ]);
    assert.equal(actualV23.title, "Extended Header Title");
    assert.deepEqual(actualV23, expectedV23);

    // ID3v2.4 with footer flag (0x10): 10-byte footer ("3DI"...) follows the declared body
    const v24Frame = buildTextFrame("TIT2", "Footer Flag Title", 4);
    const v24Header = Buffer.concat([
      Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x10]),
      encodeSynchsafe(v24Frame.length),
    ]);
    const v24Footer = Buffer.concat([
      Buffer.from([0x33, 0x44, 0x49, 0x04, 0x00, 0x10]),
      encodeSynchsafe(v24Frame.length),
    ]);
    const v24Path = path.join(tmpDir, "v24-footer.mp3");
    fs.writeFileSync(v24Path, Buffer.concat([v24Header, v24Frame, v24Footer, audioTail]));

    const expectedReadBytes = v24Header.length + v24Frame.length + v24Footer.length;
    let totalBytesRead = 0;
    const origOpen = fs.promises.open;
    fs.promises.open = async (...args) => {
      const handle = await origOpen.apply(fs.promises, args);
      const origRead = handle.read.bind(handle);
      handle.read = async (...readArgs) => {
        const res = await origRead(...readArgs);
        totalBytesRead += res.bytesRead;
        return res;
      };
      return handle;
    };

    let actualV24;
    try {
      actualV24 = await svc.readMetadata(v24Path);
    } finally {
      fs.promises.open = origOpen;
    }

    const expectedV24 = await NodeID3.Promise.read(v24Path);
    assert.equal(actualV24.title, "Footer Flag Title");
    assert.deepEqual(actualV24, expectedV24);
    assert.equal(totalBytesRead, expectedReadBytes);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("readMetadata safely clamps truncated and corrupt oversized ID3v2 headers", async () => {
  const tmpDir = createTempDir();
  try {
    // Corrupt oversized header declaring max 28-bit synchsafe size (~256 MiB) on a tiny file
    const validFrame = buildTextFrame("TIT2", "Surviving Frame", 3);
    const corruptHeader = Buffer.from([
      0x49, 0x44, 0x33, // "ID3"
      0x03, 0x00,       // v2.3.0
      0x00,             // flags
      0x7f, 0x7f, 0x7f, 0x7f, // ~256 MiB declared body size
    ]);
    const truncatedTail = Buffer.from("TPE1\x00\x00\x00\x50\x00\x00partial", "latin1");
    const corruptPath = path.join(tmpDir, "corrupt-oversized.mp3");
    fs.writeFileSync(corruptPath, Buffer.concat([corruptHeader, validFrame, truncatedTail]));

    const corruptTags = await svc.readMetadata(corruptPath);
    assert.equal(corruptTags.title, "Surviving Frame");

    // Truncated header (< 10 bytes) returns empty tag object
    const shortPath = path.join(tmpDir, "short.mp3");
    fs.writeFileSync(shortPath, Buffer.from("ID3\x03\x00", "latin1"));
    assert.deepEqual(await svc.readMetadata(shortPath), { raw: {} });

    // Header with invalid synchsafe size (bit 7 set) returns empty tag object
    const badSynchsafePath = path.join(tmpDir, "bad-synchsafe.mp3");
    fs.writeFileSync(
      badSynchsafePath,
      Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x80, 0x00, 0x00, 0x10, 0x00, 0x00])
    );
    assert.deepEqual(await svc.readMetadata(badSynchsafePath), { raw: {} });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("readMetadata returns empty tags for non-ID3 FLAC/WAV and never calls fs.readFile on large audio files", async () => {
  const tmpDir = createTempDir();
  try {
    const twoMiB = 2 * 1024 * 1024;

    const flacPath = path.join(tmpDir, "large.flac");
    const flacBuf = Buffer.alloc(twoMiB);
    flacBuf.write("fLaC", 0, "ascii");
    fs.writeFileSync(flacPath, flacBuf);

    const wavPath = path.join(tmpDir, "large.wav");
    const wavBuf = Buffer.alloc(twoMiB);
    wavBuf.write("RIFF", 0, "ascii");
    wavBuf.write("WAVE", 8, "ascii");
    fs.writeFileSync(wavPath, wavBuf);

    const largeMp3Path = path.join(tmpDir, "large-tagged.mp3");
    const id3Tag = NodeID3.create({
      title: "Large Track",
      encodedBy: "AI Music Tagger",
    });
    fs.writeFileSync(largeMp3Path, Buffer.concat([id3Tag, Buffer.alloc(twoMiB, 0x55)]));

    let readFileCalls = 0;
    let promisesReadFileCalls = 0;
    let openCalls = 0;
    let closeCalls = 0;
    const bytesByPath = new Map();

    const origReadFile = fs.readFile;
    const origPromisesReadFile = fs.promises.readFile;
    const origOpen = fs.promises.open;

    fs.readFile = (...args) => {
      readFileCalls++;
      return origReadFile.apply(fs, args);
    };
    fs.promises.readFile = (...args) => {
      promisesReadFileCalls++;
      return origPromisesReadFile.apply(fs.promises, args);
    };
    fs.promises.open = async (filePath, ...rest) => {
      openCalls++;
      const handle = await origOpen.call(fs.promises, filePath, ...rest);
      const origRead = handle.read.bind(handle);
      const origClose = handle.close.bind(handle);
      handle.read = async (...readArgs) => {
        const res = await origRead(...readArgs);
        bytesByPath.set(filePath, (bytesByPath.get(filePath) || 0) + res.bytesRead);
        return res;
      };
      handle.close = async (...closeArgs) => {
        closeCalls++;
        return origClose(...closeArgs);
      };
      return handle;
    };

    try {
      const flacTags = await svc.readMetadata(flacPath);
      const wavTags = await svc.readMetadata(wavPath);
      const mp3Tags = await svc.readMetadata(largeMp3Path);

      assert.deepEqual(flacTags, { raw: {} });
      assert.deepEqual(wavTags, { raw: {} });
      assert.equal(mp3Tags.title, "Large Track");
      assert.equal(mp3Tags.encodedBy, "AI Music Tagger");
    } finally {
      fs.readFile = origReadFile;
      fs.promises.readFile = origPromisesReadFile;
      fs.promises.open = origOpen;
    }

    assert.equal(readFileCalls, 0, "Expected zero fs.readFile calls in readMetadata");
    assert.equal(promisesReadFileCalls, 0, "Expected zero fs.promises.readFile calls in readMetadata");
    assert.equal(openCalls, 3, "Expected fs.promises.open to be called once per file");
    assert.equal(closeCalls, 3, "Expected every opened file handle to be closed");
    assert.equal(bytesByPath.get(flacPath), 10, "Expected only 10 header bytes read for non-ID3 FLAC");
    assert.equal(bytesByPath.get(wavPath), 10, "Expected only 10 header bytes read for non-ID3 WAV");
    assert.equal(
      bytesByPath.get(largeMp3Path),
      id3Tag.length,
      "Expected only ID3v2 header and tag body bytes read for large tagged MP3"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
