// One definition of a transient error (#702, #1075): what the decomposition write and a stage's source action make again after a wait.
import { isRateLimited } from './source-errors.js';

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// What gh's stderr says when GitHub or the network failed rather than the request: it carries no structured status, so the text decides.
// "Something went wrong while executing your query" is GitHub's own per-request failure (#1075). A GraphQL errors[] answer (validation,
// permission) fails at once. ponytail: a bare "timeout" also matches such an answer that echoes user text (an issue titled "timeout"),
// costing extra attempts; anchor it to gh's transport words if that ever shows up
const TRANSIENT = /REFUSED_STREAM|stream error|ECONNRESET|connection reset|timeout|timed out|HTTP 502|HTTP 503|Bad Gateway|Service Unavailable|Something went wrong while executing your query/i;

/** A failure worth making again (#702, #1075). A rate limit never is: the source backoff waits it out (#812, #1075 decision 3). */
export const isTransient = (err: unknown): boolean => !isRateLimited(err) && TRANSIENT.test(messageOf(err));

/** call, made again after each delay while it fails transiently; then one last call whose error is rethrown as it is. A non-transient
 * error is rethrown at once. onRetry hears each retried attempt (from 1), the wait ahead and its error, before the wait. */
export async function retryTransient<T>(
  call: () => Promise<T>,
  delays: readonly number[],
  sleep: (ms: number) => Promise<void>,
  onRetry?: (attempt: number, wait: number, err: unknown) => void,
): Promise<T> {
  for (const [index, wait] of delays.entries()) {
    try {
      return await call();
    } catch (err) {
      if (!isTransient(err)) throw err;
      onRetry?.(index + 1, wait, err);
      await sleep(wait);
    }
  }
  return call();
}
