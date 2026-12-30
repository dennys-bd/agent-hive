// The requests that just failed, by the message their caller was given. A toast shows that message and nothing else of the request, so this is
// how its report names it: actions share one toast helper, whose module alone says nothing.
import type { FailedRequest } from '../../ui-errors.js';

const KEPT = 20;
const FRESH_MS = 10_000; // a toast follows its failure at once: an older one with the same words is another failure

interface Failure { message: string; request: FailedRequest; at: number }
let failures: readonly Failure[] = [];

export function noteFailure(message: string, request: FailedRequest): void {
  failures = [...failures, { message, request, at: Date.now() }].slice(-KEPT);
}

/** The newest fresh request that failed with exactly `text`. */
export function failureOf(text: string): FailedRequest | undefined {
  if (text === '') return undefined;
  const oldest = Date.now() - FRESH_MS;
  return failures.filter((failure) => failure.message === text && failure.at >= oldest).at(-1)?.request;
}

/** Tests only: no failure noted. */
export function resetFailures(): void {
  failures = [];
}
