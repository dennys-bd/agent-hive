import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SourceRateLimitError } from '../src/source-errors.js';
import { isTransient, retryTransient } from '../src/transient.js';

// GitHub's own words for a request that failed on its side (#1075), as three archives of 2026-11-25 got them
const GITHUB_GENERIC = 'Something went wrong while executing your query on 2026-11-25T14:02:11Z. Please include `C3F2:1A2B:3C4D` when reporting this issue.';

function sleeper(): { waits: number[]; sleep(ms: number): Promise<void> } {
  const waits: number[] = [];
  return { waits, sleep: async (ms) => { waits.push(ms); } };
}

// A call that throws errors[k] on its k-th call (from 0) while there is one, then answers 'ok'
function calls(errors: readonly Error[]): { count(): number; call(): Promise<string> } {
  let made = 0;
  return {
    count: () => made,
    call: async () => {
      const err = errors[made];
      made += 1;
      if (err !== undefined) throw err;
      return 'ok';
    },
  };
}

test('isTransient matches GitHub\'s generic error, a refused or reset stream, a timeout, a 502 and a 503 in any case; a GraphQL refusal and a rate limit are not transient (#702, #1075)', () => {
  for (const message of [
    GITHUB_GENERIC, 'stream error: stream ID 5; REFUSED_STREAM; received from peer', 'read ECONNRESET', 'Connection reset by peer',
    'Post "https://api.github.com/graphql": net/http: TLS handshake timeout', 'i/o timed out',
    'HTTP 502: Bad Gateway (https://api.github.com/graphql)', 'HTTP 503', 'bad gateway', 'service unavailable',
  ]) assert.equal(isTransient(new Error(message)), true, message);
  for (const message of ['Resource not accessible by integration', 'was submitted too quickly', 'HTTP 401: Bad credentials', 'must have admin rights to Repository.']) {
    assert.equal(isTransient(new Error(message)), false, message);
  }
  assert.equal(isTransient('HTTP 503'), true, 'a thrown string is read as its own message');
  assert.equal(isTransient(new SourceRateLimitError('2026-11-25T15:00:00.000Z', 'HTTP 503 rate limited')), false, 'the source backoff waits a rate limit out (#812), never this retry');
});

test('retryTransient makes the call again after each transient failure, waiting the delays in order, and answers the call that went through (#1075)', async () => {
  const { waits, sleep } = sleeper();
  const flaky = calls([new Error(GITHUB_GENERIC), new Error('HTTP 502')]);
  const retries: [number, number, string][] = [];
  const answer = await retryTransient(flaky.call, [10, 20, 40], sleep, (attempt, wait, err) => retries.push([attempt, wait, (err as Error).message]));
  assert.deepEqual([answer, flaky.count(), waits], ['ok', 3, [10, 20]]);
  assert.deepEqual(retries, [[1, 10, GITHUB_GENERIC], [2, 20, 'HTTP 502']]);
});

test('retryTransient rethrows the last attempt\'s error once every delay is spent (#1075)', async () => {
  const { waits, sleep } = sleeper();
  const down = calls([new Error('HTTP 502'), new Error('HTTP 503'), new Error(GITHUB_GENERIC), new Error('never made')]);
  await assert.rejects(retryTransient(down.call, [10, 20], sleep), { message: GITHUB_GENERIC });
  assert.deepEqual([down.count(), waits], [3, [10, 20]]);
});

test('retryTransient rethrows a non-transient error after one call, with no wait (#1075)', async () => {
  const { waits, sleep } = sleeper();
  const refused = calls([new Error('must have admin rights to Repository.')]);
  let retried = false;
  await assert.rejects(retryTransient(refused.call, [10, 20], sleep, () => { retried = true; }), { message: 'must have admin rights to Repository.' });
  assert.deepEqual([refused.count(), waits, retried], [1, [], false]);
});
