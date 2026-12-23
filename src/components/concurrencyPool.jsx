/**
 * Runs `worker(item)` for every item in `items`, but never lets more
 * than `limit` calls be in flight at once. Returns results in the
 * same order as `items`, regardless of completion order.
 *
 * Simple "worker pool" pattern: spin up `limit` workers, each one
 * pulls the next unclaimed item off a shared cursor and processes it,
 * repeating until the cursor runs out.
 */
export async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex++;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  }

  const workerCount = Math.min(limit, items.length);
  const workers = Array.from({ length: workerCount }, runWorker);
  await Promise.all(workers);

  return results;
}
/**
 * A first-come, first-served gate shared by any number of callers:
 * `run(task)` starts `task()` once fewer than `limit` earlier tasks are
 * still running, strictly in the order `run` was called, and resolves or
 * rejects with whatever the task does. Unlike mapWithConcurrency, tasks can
 * join at any time from anywhere - the upload queue (picasaScreen.jsx) uses
 * one so every file's requests draw from the same budget, oldest file first.
 */
export function createLimiter(limit) {
  let active = 0;
  const waiting = [];

  function startNext() {
    while (active < limit && waiting.length > 0) {
      const { task, resolve, reject } = waiting.shift();
      active++;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => { active--; startNext(); });
    }
  }

  return function run(task) {
    return new Promise((resolve, reject) => {
      waiting.push({ task, resolve, reject });
      startNext();
    });
  };
}
