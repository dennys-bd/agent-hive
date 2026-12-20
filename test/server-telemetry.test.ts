import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MARKER_FILE } from '../src/benchmark/run-home.js';
import type { Manifest } from '../src/package-manifest.js';
import { createServer } from '../src/server.js';
import { TOO_MANY_MESSAGE } from '../src/server-telemetry.js';
import type { Telemetry } from '../src/telemetry.js';
import { bootTelemetry } from '../src/telemetry-boot.js';
import { TELEMETRY_FILE } from '../src/telemetry-consent.js';
import { hasTelemetryStore, TELEMETRY_DB } from '../src/telemetry-store.js';
import type { TelemetryInfo, TelemetryPage } from '../src/types.js';
import { fakeLog } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// The telemetry routes (#761) over the real telemetry of a home, on a daemon in setup mode. Nothing here outlives the first minute, so nothing is sent
const OFFICIAL = async (): Promise<Manifest> => ({ version: '0.1.0', telemetryKey: randomUUID() });
interface Started { home: string; lines: string[]; ask(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<[number, unknown]>; close(): Promise<void> }

async function start(t: TestContext, given?: { home?: string; telemetry?: Telemetry }): Promise<Started> {
  const home = given?.home ?? await tempDir(t, 'telemetry-');
  const { log, lines } = fakeLog();
  const telemetry = given?.telemetry ?? await bootTelemetry(home, log, {}, OFFICIAL);
  const server = createServer({ home, log, secret: SECRET, telemetry });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  const ask: Started['ask'] = async (method, path, body, headers = { 'x-hive-ui': '1' }) => {
    const res = await hiveFetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...headers, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return [res.status, await res.json()];
  };
  return { home, lines, ask, close: () => server.close() };
}

test('a yes is saved and answers the id, and the server\'s own facts then show in the history (#761)', async (t) => {
  const { home, ask } = await start(t);
  assert.deepEqual(await ask('GET', '/telemetry'), [200, { status: { state: 'pending' }, stored: 0 }]);
  const [status, info] = await ask('PUT', '/telemetry', { enabled: true });
  const { installId } = info as TelemetryInfo;
  assert.deepEqual([status, (info as TelemetryInfo).status], [200, { state: 'enabled' }]);
  assert.equal((JSON.parse(await readFile(join(home, TELEMETRY_FILE), 'utf8')) as { installId: string }).installId, installId);
  assert.deepEqual(await ask('GET', '/telemetry/events'), [200, { entries: [] }]); // PUT's own ui.action is not on the list
});

test('every fact the server writes reaches telemetry, beside the usage store (#761)', async (t) => {
  const seen: string[] = [];
  const telemetry: Telemetry = {
    record: (fact) => { seen.push(fact.event); }, info: () => ({ status: { state: 'enabled' }, stored: 0 }), page: () => ({ entries: [] }),
    choose: () => ({ status: { state: 'enabled' }, stored: 0 }), erase: () => ({ status: { state: 'pending' }, stored: 0 }), close: () => { seen.push('closed'); },
  };
  const { ask, close } = await start(t, { telemetry });
  await ask('PUT', '/telemetry', { enabled: true });
  await close();
  assert.ok(seen.includes('ui.action'), seen.join(' '));
  assert.equal(seen.at(-1), 'closed');
});

test('only the dashboard may answer or delete, and a wrong body or cursor is a 400 (#761)', async (t) => {
  const { ask } = await start(t);
  assert.equal((await ask('PUT', '/telemetry', { enabled: true }, {}))[0], 403);
  assert.equal((await ask('DELETE', '/telemetry', undefined, {}))[0], 403);
  for (const body of [{}, { enabled: 'yes' }, []]) assert.deepEqual(await ask('PUT', '/telemetry', body), [400, { error: 'enabled must be a boolean' }]);
  for (const query of ['before=x', 'before=-1', 'before=1&before=2', 'before=']) {
    assert.deepEqual(await ask('GET', `/telemetry/events?${query}`), [400, { error: 'before must be a whole number' }], query);
  }
  assert.deepEqual(((await ask('GET', '/telemetry/events?before=9'))[1] as TelemetryPage).entries, []);
});

test('a blocked Hive refuses a yes with the reason, and the eleventh yes is a 429 (#761)', async (t) => {
  const blocked = await start(t, { telemetry: await bootTelemetry(await tempDir(t, 'telemetry-'), fakeLog().log, { DO_NOT_TRACK: '1' }, OFFICIAL) });
  assert.deepEqual(await blocked.ask('PUT', '/telemetry', { enabled: true }), [409, { error: 'telemetry is not available here: do_not_track' }]);
  const { ask } = await start(t);
  for (let n = 0; n < 10; n += 1) {
    assert.equal((await ask('PUT', '/telemetry', { enabled: true }))[0], 200);
    await ask('PUT', '/telemetry', { enabled: false });
  }
  assert.deepEqual(await ask('PUT', '/telemetry', { enabled: true }), [429, { error: TOO_MANY_MESSAGE }]);
});

test('DELETE forgets the id; a failure is a 500 with the raw words only in the log (#761)', async (t) => {
  const { ask } = await start(t);
  await ask('PUT', '/telemetry', { enabled: true });
  assert.deepEqual(await ask('DELETE', '/telemetry'), [200, { status: { state: 'disabled', reason: 'user_opt_out' }, stored: 0 }]);
  const fail = (): never => { throw new Error('raw words'); };
  const broken = await start(t, { telemetry: { record: () => undefined, info: fail, page: fail, choose: fail, erase: fail, close: () => undefined } });
  for (const [method, path, error] of [['GET', '/telemetry', 'the status was not read'], ['GET', '/telemetry/events', 'the history was not read'], ['PUT', '/telemetry', 'the answer was not saved'], ['DELETE', '/telemetry', 'the id and the history were not deleted']] as const) {
    assert.deepEqual(await broken.ask(method, path, method === 'PUT' ? { enabled: false } : undefined), [500, { error }]);
    assert.ok(broken.lines.includes(`ERROR telemetry: ${error}: raw words`), broken.lines.join('\n'));
  }
});

test('a boot is blocked without a key, in a run home or with a history it cannot open, and creates no history then (#761)', async (t) => {
  const reasonOf = async (home: string, read = OFFICIAL): Promise<unknown> => {
    const telemetry = await bootTelemetry(home, fakeLog().log, {}, read);
    t.after(() => telemetry.close());
    return telemetry.info().status;
  };
  const home = await tempDir(t, 'telemetry-');
  assert.deepEqual(await reasonOf(home, async () => ({ version: '0.1.0' })), { state: 'disabled', reason: 'no_key' });
  assert.deepEqual(await reasonOf(home, () => Promise.reject(new Error('gone'))), { state: 'disabled', reason: 'no_key' });
  await writeFile(join(home, MARKER_FILE), '{');
  assert.deepEqual(await reasonOf(home), { state: 'disabled', reason: 'benchmark_run' });
  assert.equal(hasTelemetryStore(home), false);
  const broken = await tempDir(t, 'telemetry-');
  await writeFile(join(broken, TELEMETRY_DB), 'not a database, '.repeat(64));
  const telemetry = await bootTelemetry(broken, fakeLog().log, {}, OFFICIAL);
  assert.deepEqual(telemetry.info().status, { state: 'disabled', reason: 'store_unavailable' });
  telemetry.erase();
  assert.equal(hasTelemetryStore(broken), false);
});
