import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNotConnected, isRateLimited } from '../../src/source-errors.js';
import { ClickupHttpError, clickupFetch, type ClickupFetchDeps } from '../../src/sources/clickup-fetch.js';

const TEAM = '9000000001';
const TOKEN = 'fake-clickup-token-1';
const BODY_TEXT = 'words of the answer';
const NOW = Date.parse('2030-01-01T00:00:00.000Z');
const NOW_SECONDS = NOW / 1000;

interface Call { url: string; init: RequestInit }

function harness(res: Response, token: string | null = TOKEN) {
  const calls: Call[] = [];
  const deps: ClickupFetchDeps = {
    team: TEAM,
    credential: async () => (token === null ? undefined : { token }),
    now: () => NOW,
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return res;
    }) as unknown as typeof fetch,
  };
  return { calls, deps };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers });
const failure = (res: Response): Promise<unknown> => clickupFetch('/v2/user', {}, harness(res).deps).then(() => assert.fail('the call must reject'), (err: unknown) => err);

test('sends the bare token to the API base and answers the parsed JSON; a caller\'s own header never replaces it', async () => {
  const { calls, deps } = harness(json({ user: { id: 1 } }));
  const init = { method: 'PUT', body: '{}', headers: { Authorization: 'other' } };
  assert.deepEqual(await clickupFetch('/v2/user', init, deps), { user: { id: 1 } });
  assert.equal(calls[0].url, 'https://api.clickup.com/api/v2/user');
  assert.deepEqual(calls[0].init.headers, { Authorization: TOKEN, Accept: 'application/json', 'content-type': 'application/json' });
  assert.deepEqual([calls[0].init.method, calls[0].init.body, calls[0].init.redirect], ['PUT', '{}', 'manual']);
  assert.ok(calls[0].init.signal);
});

test('a bad path, a missing credential and a malformed token are refused before any fetch, and the token is not quoted', async () => {
  const path = harness(json({}));
  await assert.rejects(clickupFetch('v2/user', {}, path.deps), { message: 'clickup api path must start with /' });
  const none = harness(json({}), null);
  await assert.rejects(clickupFetch('/v2/user', {}, none.deps), (err: unknown) => isNotConnected(err) && err.source === `clickup:${TEAM}`);
  await assert.rejects(clickupFetch('/v2/user', {}, { ...none.deps, team: undefined }), (err: unknown) => isNotConnected(err) && err.source === 'clickup');
  const malformed = harness(json({}), `${TOKEN}\nx`);
  await assert.rejects(clickupFetch('/v2/user', {}, malformed.deps), { message: 'clickup: malformed token' });
  assert.deepEqual([path.calls.length, none.calls.length, malformed.calls.length], [0, 0, 0]);
});

async function retryAfterMs(headers: Record<string, string>): Promise<number> {
  const err = await failure(json({ ECODE: 'APP_002' }, 429, headers));
  assert.ok(isRateLimited(err));
  return Date.parse(err.retryAt) - NOW;
}

test('a 429 waits until x-ratelimit-reset, and reads retry-after only when that header is missing', async () => {
  assert.equal(await retryAfterMs({ 'x-ratelimit-reset': String(NOW_SECONDS + 48), 'retry-after': '60' }), 48_000);
  assert.equal(await retryAfterMs({ 'retry-after': '30' }), 30_000);
  assert.equal(await retryAfterMs({}), 60_000);
});

test('an unreadable, zero or past retry time waits 60 s, even beside a valid retry-after, and a far one is cut to an hour', async () => {
  for (const reset of ['soon', '', '0', String(NOW_SECONDS), String(NOW_SECONDS - 5)]) {
    assert.equal(await retryAfterMs({ 'x-ratelimit-reset': reset, 'retry-after': '30' }), 60_000, `reset "${reset}"`);
  }
  for (const after of ['soon', '0']) assert.equal(await retryAfterMs({ 'retry-after': after }), 60_000, `retry-after "${after}"`);
  assert.equal(await retryAfterMs({ 'x-ratelimit-reset': '99999999999999999999' }), 3_600_000);
  assert.equal(await retryAfterMs({ 'retry-after': '86400' }), 3_600_000);
});

test('a 401 is not connected only with the codes of a refused token', async () => {
  for (const ECODE of ['OAUTH_019', 'OAUTH_021', 'OAUTH_025', 'OAUTH_077']) {
    const err = await failure(json({ err: BODY_TEXT, ECODE }, 401));
    assert.ok(isNotConnected(err), ECODE);
    assert.equal(err.source, `clickup:${TEAM}`);
  }
});

test('any other 401 is the call\'s own failure, never the not-connected error', async () => {
  const cases: [Response, string | undefined][] = [
    [json({ err: 'Team not authorized', ECODE: 'OAUTH_027' }, 401), 'OAUTH_027'],
    [json({ ECODE: 'OAUTH_999' }, 401), 'OAUTH_999'],
    [json({}, 401), undefined],
    [new Response('not json', { status: 401 }), undefined],
  ];
  for (const [res, ecode] of cases) {
    const err = await failure(res);
    assert.ok(err instanceof ClickupHttpError);
    assert.deepEqual([err.status, err.ecode], [401, ecode]);
  }
});

test('another refusal carries its status and ECODE; a code that is no short code is left out', async () => {
  for (const status of [302, 400, 404, 500]) {
    const err = await failure(json({ err: BODY_TEXT, ECODE: 'ITEM_114' }, status));
    assert.ok(err instanceof ClickupHttpError);
    assert.deepEqual([err.status, err.ecode, err.message], [status, 'ITEM_114', `clickup api: HTTP ${status} (ITEM_114)`]);
  }
  for (const ECODE of [7, BODY_TEXT, 'A'.repeat(41), '']) {
    const err = await failure(json({ ECODE }, 500));
    assert.ok(err instanceof ClickupHttpError);
    assert.deepEqual([err.ecode, err.message], [undefined, 'clickup api: HTTP 500']);
  }
});

test('no error holds the token or the answer\'s text', async () => {
  const echo = { err: `${BODY_TEXT} ${TOKEN}` };
  const answers = [
    json({ ...echo, ECODE: 'OAUTH_025' }, 401), json({ ...echo, ECODE: 'APP_002' }, 429), json({ ...echo, ECODE: echo.err }, 500),
    new Response(`${BODY_TEXT} ${TOKEN}`, { status: 200 }),
  ];
  for (const res of answers) {
    const err = await failure(res);
    assert.ok(err instanceof Error);
    const held = Object.getOwnPropertyNames(err).map((key) => String((err as unknown as Record<string, unknown>)[key])).join('\n');
    assert.ok(!held.includes(TOKEN) && !held.includes(BODY_TEXT), err.message);
  }
  await assert.rejects(clickupFetch('/v2/user', {}, harness(new Response('nope')).deps), { message: 'clickup api: invalid JSON body' });
});

test('an ok answer with no body is undefined', async () => {
  assert.equal(await clickupFetch('/v2/task/1', { method: 'DELETE' }, harness(new Response(null, { status: 204 })).deps), undefined);
  assert.equal(await clickupFetch('/v2/task/1', {}, harness(new Response('')).deps), undefined);
});

test('an error of fetch itself reaches the caller as it is: the offline checks read it', async () => {
  const offline = new TypeError('fetch failed');
  const fetch = (async () => { throw offline; }) as unknown as typeof globalThis.fetch;
  await assert.rejects(clickupFetch('/v2/user', {}, { ...harness(json({})).deps, fetch }), (err: unknown) => err === offline);
});
