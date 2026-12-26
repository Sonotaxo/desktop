import { describe, it, expect } from "vitest";
import {
  DEFAULT_BATCH_CONCURRENCY,
  DEFAULT_TAG_WRITE_CONCURRENCY,
  runWithConcurrency,
} from "./batchRunner";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("runWithConcurrency", () => {
  it("exports expected default concurrency limits", () => {
    expect(DEFAULT_BATCH_CONCURRENCY).toBe(3);
    expect(DEFAULT_TAG_WRITE_CONCURRENCY).toBe(4);
  });

  it("returns an empty array for empty input", async () => {
    const called: number[] = [];
    const results = await runWithConcurrency([], 3, async (item: number) => {
      called.push(item);
      return item;
    });
    expect(results).toEqual([]);
    expect(called).toEqual([]);
  });

  it("enforces the concurrency cap and resolves all items in input order", async () => {
    const items = Array.from({ length: 10 }, (_, i) => i);
    let inFlight = 0;
    let maxInFlight = 0;

    const results = await runWithConcurrency(items, 3, async (item) => {
      inFlight++;
      if (inFlight > maxInFlight) {
        maxInFlight = inFlight;
      }
      // Vary durations so items finish out of order
      await sleep((items.length - item) * 4);
      inFlight--;
      return item * 10;
    });

    expect(maxInFlight).toBe(3);
    expect(results).toHaveLength(10);
    results.forEach((result, idx) => {
      expect(result).toEqual({ status: "fulfilled", value: idx * 10 });
    });
  });

  it("isolates per-item errors so one failure does not abort remaining items", async () => {
    const items = [0, 1, 2, 3, 4, 5];
    const processed: number[] = [];

    const results = await runWithConcurrency(items, 3, async (item) => {
      await sleep(10);
      processed.push(item);
      if (item === 1 || item === 4) {
        throw new Error(`boom-${item}`);
      }
      return `ok-${item}`;
    });

    expect(processed.sort((a, b) => a - b)).toEqual(items);
    expect(results).toHaveLength(6);
    expect(results[0]).toEqual({ status: "fulfilled", value: "ok-0" });
    expect(results[1].status).toBe("rejected");
    if (results[1].status === "rejected") {
      expect((results[1].reason as Error).message).toBe("boom-1");
    }
    expect(results[2]).toEqual({ status: "fulfilled", value: "ok-2" });
    expect(results[3]).toEqual({ status: "fulfilled", value: "ok-3" });
    expect(results[4].status).toBe("rejected");
    if (results[4].status === "rejected") {
      expect((results[4].reason as Error).message).toBe("boom-4");
    }
    expect(results[5]).toEqual({ status: "fulfilled", value: "ok-5" });
  });

  it("respects the stop predicate by not claiming new items while settling in-flight items", async () => {
    const items = Array.from({ length: 9 }, (_, i) => i);
    const started: number[] = [];
    const finished: number[] = [];
    let stopped = false;

    const results = await runWithConcurrency(
      items,
      3,
      async (item) => {
        started.push(item);
        if (item === 0) {
          // Trigger stop while the first wave (0, 1, 2) is in flight
          await sleep(15);
          stopped = true;
        } else {
          await sleep(30);
        }
        finished.push(item);
        return item;
      },
      { shouldStop: () => stopped }
    );

    // Only the initial wave of 3 workers should have claimed items
    expect(started.sort((a, b) => a - b)).toEqual([0, 1, 2]);
    expect(finished.sort((a, b) => a - b)).toEqual([0, 1, 2]);
    expect(results).toHaveLength(3);
    expect(results).toEqual([
      { status: "fulfilled", value: 0 },
      { status: "fulfilled", value: 1 },
      { status: "fulfilled", value: 2 },
    ]);
  });

  it("returns no settled items when already stopped before start", async () => {
    const started: number[] = [];
    const results = await runWithConcurrency(
      [1, 2, 3],
      3,
      async (item) => {
        started.push(item);
        return item;
      },
      { shouldStop: () => true }
    );

    expect(started).toEqual([]);
    expect(results).toEqual([]);
  });

  it("clamps invalid concurrency values safely to at least 1", async () => {
    const results = await runWithConcurrency([1, 2, 3], 0, async (x) => x + 1);
    expect(results).toEqual([
      { status: "fulfilled", value: 2 },
      { status: "fulfilled", value: 3 },
      { status: "fulfilled", value: 4 },
    ]);
  });

  it("regression: 6-track mocked batch completes in less than 50% of sequential wall-clock time", async () => {
    const tracks = Array.from({ length: 6 }, (_, i) => `track-${i}.mp3`);
    const delayMs = 60;

    const seqStart = performance.now();
    await runWithConcurrency(tracks, 1, async (t) => {
      await sleep(delayMs);
      return t;
    });
    const seqDuration = performance.now() - seqStart;

    const concStart = performance.now();
    await runWithConcurrency(tracks, DEFAULT_BATCH_CONCURRENCY, async (t) => {
      await sleep(delayMs);
      return t;
    });
    const concDuration = performance.now() - concStart;

    expect(concDuration).toBeLessThan(seqDuration * 0.5);
  });
});
