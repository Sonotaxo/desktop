export const DEFAULT_BATCH_CONCURRENCY = 3;
export const DEFAULT_TAG_WRITE_CONCURRENCY = 4;

export interface RunWithConcurrencyOptions {
  shouldStop?: () => boolean;
}

/**
 * Runs an async worker over a list of items with a bounded number of concurrent workers.
 * Errors thrown by individual worker invocations are isolated and returned as rejected
 * PromiseSettledResult entries so one failing item never aborts remaining items.
 */
export async function runWithConcurrency<T, R = void>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  options?: RunWithConcurrencyOptions
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) {
    return [];
  }

  const normalizedConcurrency = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1;
  const limit = Math.max(1, Math.min(normalizedConcurrency || 1, items.length));
  const settled: Array<PromiseSettledResult<R> | undefined> = new Array(items.length);
  const shouldStop = options?.shouldStop;
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      if (shouldStop?.()) {
        break;
      }

      const currentIndex = nextIndex++;
      const item = items[currentIndex];

      try {
        const value = await worker(item, currentIndex);
        settled[currentIndex] = { status: "fulfilled", value };
      } catch (reason: unknown) {
        settled[currentIndex] = { status: "rejected", reason };
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return settled.filter((result): result is PromiseSettledResult<R> => result !== undefined);
}
