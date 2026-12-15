// An automated wake refused with a retryable error (err.retryable === true, e.g.
// an extension's launchContext `{ refuse, retryable: true }` or a pending
// restart) is retried with backoff capped at 30 seconds, about 5 minutes in all,
// before the caller surfaces the error. Any other error is thrown at once.
export const WAKE_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000, ...Array(9).fill(30000)];

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function retryRetryable(attempt, { delays = WAKE_RETRY_DELAYS_MS, sleep = defaultSleep } = {}) {
  for (let i = 0; ; i += 1) {
    try {
      return await attempt(i);
    } catch (err) {
      if (err?.retryable !== true || i >= delays.length) throw err;
      await sleep(delays[i]);
    }
  }
}
