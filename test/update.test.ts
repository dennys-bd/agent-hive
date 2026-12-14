import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import type { UpdateState } from '../src/types.js';
import { createUpdateCheck, type Fetch, type FetchAnswer, isNewer, isReleaseUrl, parseRepository, parseVersion, UPDATE_INTERVAL_MS } from '../src/update.js';

// The update check (#1165) over a fake fetch that answers from a queue, under mocked intervals: a tick is the next day's check

const REPO = { owner: 'acme', name: 'hive' };
const RELEASE = 'https://github.com/acme/hive/releases/tag/v0.2.0';
const RELEASE_3 = 'https://github.com/acme/hive/releases/tag/v0.3.0';
const LATEST = 'https://api.github.com/repos/acme/hive/releases/latest';
const AVAILABLE: UpdateState = { kind: 'available', version: '0.2.0', url: RELEASE, downloadFailed: false };
const NONE: UpdateState = { kind: 'none' };

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const answer = (status: number, body: unknown = {}): Promise<FetchAnswer> =>
  Promise.resolve({ status, ok: status >= 200 && status < 300, json: () => Promise.resolve(body) });
const release = (tag: unknown, url: unknown = RELEASE): Promise<FetchAnswer> => answer(200, { tag_name: tag, html_url: url });

function rig(t: TestContext, current = '0.1.0') {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const queue: (() => Promise<FetchAnswer>)[] = [];
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const logs: string[] = [];
  const changes: UpdateState[] = [];
  const fetch: Fetch = (url, init) => {
    calls.push({ url, headers: init.headers });
    const next = queue.shift();
    return next === undefined ? Promise.reject(new Error('no answer queued')) : next();
  };
  const check = createUpdateCheck({
    fetch, current, repository: REPO, intervalMs: UPDATE_INTERVAL_MS,
    log: (line) => { logs.push(line); },
    onChange: (state) => { changes.push(state); },
  });
  const nextDay = async (): Promise<void> => {
    t.mock.timers.tick(UPDATE_INTERVAL_MS);
    await flush();
  };
  return { check, queue, calls, logs, changes, nextDay };
}

test('UPDATE_INTERVAL_MS is one day (#1165)', () => {
  assert.equal(UPDATE_INTERVAL_MS, 24 * 60 * 60 * 1000);
});

test('parseVersion reads MAJOR.MINOR.PATCH with an optional v, and nothing else (#1165)', () => {
  assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3]);
  assert.deepEqual(parseVersion('v10.0.12'), [10, 0, 12]);
  for (const bad of ['', '1.2', 'v1.2.3.4', '1.2.3-beta.1', 'V1.2.3', ' 1.2.3', 'release-1']) assert.equal(parseVersion(bad), undefined, bad);
});

test('isNewer compares numerically, major then minor then patch (#1165)', () => {
  assert.equal(isNewer([2, 0, 0], [1, 9, 9]), true, 'major');
  assert.equal(isNewer([1, 10, 0], [1, 9, 9]), true, 'minor, numerically: 10 > 9');
  assert.equal(isNewer([1, 2, 4], [1, 2, 3]), true, 'patch');
  assert.equal(isNewer([1, 2, 3], [1, 2, 3]), false, 'equal');
  assert.equal(isNewer([1, 2, 2], [1, 2, 3]), false, 'older patch');
  assert.equal(isNewer([0, 9, 9], [1, 0, 0]), false, 'older major');
});

test('parseRepository reads the github:<owner>/<name> shorthand, and refuses anything else (#1165)', () => {
  assert.deepEqual(parseRepository('github:acme/hive'), REPO);
  assert.deepEqual(parseRepository('github:acme-co/hive.app'), { owner: 'acme-co', name: 'hive.app' });
  for (const bad of [undefined, 42, '', 'acme/hive', 'github:acme', 'github:acme/hive/x', 'gitlab:acme/hive', { type: 'git', url: 'https://github.com/acme/hive' }]) {
    assert.equal(parseRepository(bad), undefined, JSON.stringify(bad));
  }
});

test('isReleaseUrl takes only an https github.com URL under the repository\'s releases, written as the URL parser writes it (#1165)', () => {
  assert.equal(isReleaseUrl(RELEASE, REPO), true);
  assert.equal(isReleaseUrl('https://github.com/Acme/Hive/releases/tag/v0.2.0', REPO), true, 'GitHub paths ignore case');
  const refused = [
    'https://user:pw@github.com/acme/hive/releases/tag/v0.2.0',
    'https://github.com/acme/hive-evil/releases/tag/v0.2.0',
    42, undefined, '',
    'https://github.com/other/hive/releases/tag/v0.2.0',
    'http://github.com/acme/hive/releases/tag/v0.2.0',
    'https://github.com.evil.example/acme/hive/releases/tag/v0.2.0',
    'https://github.com/acme/hive/releases/../../evil',
    'https://github.com/acme/hive/pulls',
    'javascript:alert(1)',
  ];
  for (const bad of refused) assert.equal(isReleaseUrl(bad, REPO), false, String(bad));
});

test('start checks at once: a newer release sets available with its version and URL, one onChange, the endpoint asked with no token (#1165)', async (t) => {
  const h = rig(t);
  h.queue.push(() => release('v0.2.0'));
  await h.check.start();
  assert.deepEqual(h.check.state(), AVAILABLE);
  assert.deepEqual(h.changes, [AVAILABLE]);
  assert.deepEqual(h.calls, [{ url: LATEST, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agent-hive' } }]);
  assert.deepEqual(h.logs, []);
});

test('an equal or an older release, and a 404 (no published release yet), set nothing and log nothing (#1165)', async (t) => {
  const h = rig(t);
  h.queue.push(() => release('0.1.0'), () => release('v0.0.9'), () => answer(404));
  await h.check.start();
  await h.nextDay();
  await h.nextDay();
  assert.equal(h.calls.length, 3, 'one check at start, one a day');
  assert.deepEqual(h.check.state(), NONE);
  assert.deepEqual([h.changes, h.logs], [[], []]);
});

test('a 500, a network error and a malformed body each log one line and keep the notice already shown (#1165)', async (t) => {
  const h = rig(t);
  h.queue.push(
    () => release('v0.2.0'),
    () => answer(500),
    () => Promise.reject(new TypeError('fetch failed')),
    () => answer(200, 'not an object'),
    () => release('latest'),
    () => release('v0.3.0', 'https://example.com/acme/hive/releases/tag/v0.3.0'),
  );
  await h.check.start();
  for (let day = 0; day < 5; day += 1) await h.nextDay();
  assert.deepEqual(h.check.state(), AVAILABLE, 'the earlier state stays');
  assert.deepEqual(h.changes, [AVAILABLE]);
  assert.deepEqual(h.logs, [
    'update: GitHub answered 500',
    'update: fetch failed',
    'update: the latest release\'s tag does not parse',
    'update: the latest release\'s tag does not parse',
    'update: the latest release\'s URL is not under the repository\'s releases',
  ]);
});

test('onChange fires only when the state changes: the same newer release twice is one change, a newer one another (#1165)', async (t) => {
  const h = rig(t);
  h.queue.push(() => release('v0.2.0'), () => release('v0.2.0'), () => release('v0.3.0', RELEASE_3));
  await h.check.start();
  await h.nextDay();
  await h.nextDay();
  assert.deepEqual(h.changes, [AVAILABLE, { kind: 'available', version: '0.3.0', url: RELEASE_3, downloadFailed: false }]);
});

test('stop clears the interval and sets none, telling onChange; a check in flight when it stops sets nothing (#1165)', async (t) => {
  const h = rig(t);
  h.queue.push(() => release('v0.2.0'));
  await h.check.start();
  let answerLate: (late: FetchAnswer) => void = () => undefined;
  h.queue.push(() => new Promise<FetchAnswer>((resolve) => { answerLate = resolve; }));
  t.mock.timers.tick(UPDATE_INTERVAL_MS); // the next day's check is in flight
  h.check.stop();
  answerLate({ status: 200, ok: true, json: () => Promise.resolve({ tag_name: 'v0.3.0', html_url: RELEASE_3 }) });
  await flush();
  assert.deepEqual(h.check.state(), NONE);
  assert.deepEqual(h.changes, [AVAILABLE, NONE]);
  await h.nextDay();
  assert.equal(h.calls.length, 2, 'no check after stop');
  h.queue.push(() => release('v0.2.0'));
  await h.check.start();
  assert.deepEqual([h.calls.length, h.check.state()], [3, AVAILABLE], 'start again checks at once');
});

test('a running version that does not parse is a failed check: one log line, nothing asked of GitHub (#1165)', async (t) => {
  const h = rig(t, '0.1.0-dev');
  await h.check.start();
  assert.deepEqual([h.calls.length, h.logs], [0, ['update: the running version does not parse: 0.1.0-dev']]);
});
