"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_TAG_WRITE_CONCURRENCY = exports.DEFAULT_BATCH_CONCURRENCY = void 0;
exports.runWithConcurrency = runWithConcurrency;
exports.DEFAULT_BATCH_CONCURRENCY = 3;
exports.DEFAULT_TAG_WRITE_CONCURRENCY = 4;
/**
 * Runs an async worker over a list of items with a bounded number of concurrent workers.
 * Errors thrown by individual worker invocations are isolated and returned as rejected
 * PromiseSettledResult entries so one failing item never aborts remaining items.
 */
async function runWithConcurrency(items, concurrency, worker, options) {
    if (items.length === 0) {
        return [];
    }
    const normalizedConcurrency = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1;
    const limit = Math.max(1, Math.min(normalizedConcurrency || 1, items.length));
    const settled = new Array(items.length);
    const shouldStop = options?.shouldStop;
    let nextIndex = 0;
    async function runWorker() {
        while (nextIndex < items.length) {
            if (shouldStop?.()) {
                break;
            }
            const currentIndex = nextIndex++;
            const item = items[currentIndex];
            try {
                const value = await worker(item, currentIndex);
                settled[currentIndex] = { status: "fulfilled", value };
            }
            catch (reason) {
                settled[currentIndex] = { status: "rejected", reason };
            }
        }
    }
    await Promise.all(Array.from({ length: limit }, () => runWorker()));
    return settled.filter((result) => result !== undefined);
}
