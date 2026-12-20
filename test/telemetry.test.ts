import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FactRecord } from '../src/facts.js';
import { createTelemetry, MAX_OPT_INS, NO_TELEMETRY, type Telemetry, type TelemetryDeps, TelemetryRefused } from '../src/telemetry.js';
import { optIn, optOut, readChoice, TELEMETRY_FILE, writeChoice } from '../src/telemetry-consent.js';
import { BATCH_MAX, FULL, SEND_EVERY_MS } from '../src/telemetry-queue.js';
import { openTelemetryStore, TELEMETRY_DB, type TelemetryStore } from '../src/telemetry-store.js';
import { fakeLog } from './fakes.js';
import { tempDir } from './temp-dir.js';

const KEY = randomUUID(); // never a token's shape
const NOW = '2026-12-19T12:00:00.000Z';
const FACT: FactRecord = { v: 1, ts: NOW, level: 'info', event: 'hive.booted', duration_ms: 5 } as unknown as FactRecord;
interface Sent { url: string; headers: Headers; uuids: string[]; payloads: string[]; signal: AbortSignal }
type Reply = (sent: Sent) => Response | Promise<Response>;
const answer = (result: string): Reply => ({ uuids }) => Response.json({ results: Object.fromEntries(uuids.map((uuid) => [uuid, { result }])) });
const status = (code: number): Reply => () => new Response('', { status: code });

interface Harness { home: string; store: TelemetryStore; telemetry: Telemetry; sent: Sent[]; lines: string[]; reply(next: Reply): void; tick(ms: number): Promise<void>; states(): string[] }

/** A daemon's telemetry over a real store and file, a fake PostHog and a clock the test moves. */
async function started(t: TestContext, over: Partial<TelemetryDeps> = {}, before: (home: string, store: TelemetryStore) => void = () => undefined): Promise<Harness> {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const home = await tempDir(t, 'telemetry-');
  const { log, lines } = fakeLog();
  const store = await openTelemetryStore(home, log);
  assert.ok(store !== undefined);
  before(home, store);
  const sent: Sent[] = [];
  let reply = answer('ok');
  const fetchFake = (async (url: string, init: RequestInit) => {
    const batch = (JSON.parse(String(init.body)) as { batch: { uuid: string }[] }).batch;
    const one = { url, headers: new Headers(init.headers), uuids: batch.map((e) => e.uuid), payloads: batch.map((e) => JSON.stringify(e)), signal: init.signal as AbortSignal };
    sent.push(one);
    return reply(one);
  }) as typeof fetch;
  const telemetry = createTelemetry({
    home, block: undefined, store, machine: { appVersion: '0.1.0', platform: 'darwin', arch: 'arm64', osRelease: '25.2.0' }, send: { key: KEY, fetch: fetchFake }, log, ...over,
  });
  t.after(() => telemetry.close());
  const tick = async (ms: number): Promise<void> => {
    t.mock.timers.tick(ms);
    for (let n = 0; n < 5; n += 1) await new Promise((resolve) => { setImmediate(resolve); }); // the request and its answer
  };
  return { home, store, telemetry, sent, lines, reply: (next) => { reply = next; }, tick, states: () => telemetry.page().entries.map((e) => e.delivery) };
}

test('nothing is stored or sent before a yes, and after it an event goes within a minute, byte for byte as stored (#761)', async (t) => {
  const { telemetry, sent, tick, states } = await started(t);
  telemetry.record(FACT);
  assert.deepEqual(telemetry.info(), { status: { state: 'pending' }, stored: 0 });
  telemetry.choose(true);
  telemetry.record(FACT);
  assert.deepEqual(states(), ['pending']);
  await tick(SEND_EVERY_MS - 1);
  assert.equal(sent.length, 0);
  await tick(1);
  assert.deepEqual(sent[0]?.payloads, telemetry.page().entries.map((e) => e.payload));
  assert.deepEqual([sent[0]?.url, sent[0]?.headers.get('authorization')], ['https://eu.i.posthog.com/i/v1/analytics/events', `Bearer ${KEY}`]);
  assert.deepEqual(states(), ['sent']);
});

test('a full queue sends at once, a hundred at most in a request and one request at a time (#761)', async (t) => {
  const { telemetry, sent, reply, tick } = await started(t);
  const held: (() => void)[] = [];
  reply((one) => new Promise((resolve) => { held.push(() => { resolve(answer('ok')(one)); }); }));
  telemetry.choose(true);
  for (let n = 0; n < FULL; n += 1) telemetry.record(FACT);
  await tick(0);
  assert.equal(sent[0]?.uuids.length, FULL);
  for (let n = 0; n < BATCH_MAX + FULL; n += 1) telemetry.record(FACT);
  await tick(SEND_EVERY_MS);
  assert.equal(sent.length, 1);
  held[0]?.();
  await tick(0);
  await tick(0);
  assert.equal(sent[1]?.uuids.length, BATCH_MAX);
});

test('a retry repeats the request id and the events, waits twice as long each time, and an hour at most (#761)', async (t) => {
  const { telemetry, sent, reply, tick, states, lines } = await started(t);
  reply(status(503));
  telemetry.choose(true);
  telemetry.record(FACT);
  await tick(SEND_EVERY_MS);
  telemetry.record(FACT);
  for (const [tries, minutes] of [1, 2, 4, 8, 16, 32, 60, 60].entries()) {
    await tick(minutes * 60_000 - 1);
    assert.equal(sent.length, tries + 1, `${minutes} min`);
    await tick(1);
    assert.equal(sent.length, tries + 2);
  }
  assert.deepEqual([sent.at(-1)?.headers.get('PostHog-Attempt'), sent.at(-1)?.uuids], ['9', sent[0]?.uuids]);
  assert.equal(new Set(sent.map((one) => one.headers.get('PostHog-Request-Id'))).size, 1);
  assert.equal(lines[0], 'WARN telemetry: 1 events not sent (503), trying again');
  reply(answer('ok'));
  await tick(3_600_000);
  await tick(SEND_EVERY_MS);
  assert.deepEqual(states(), ['sent', 'sent']);
});

test('a retry leaves out the events the store no longer holds (#761)', async (t) => {
  const { home, telemetry, sent, reply, tick } = await started(t);
  telemetry.choose(true);
  for (let n = 0; n < 2; n += 1) telemetry.record(FACT);
  reply(status(503));
  await tick(SEND_EVERY_MS);
  const [gone, kept] = sent[0]?.uuids ?? [];
  const db = new DatabaseSync(join(home, TELEMETRY_DB));
  db.prepare('DELETE FROM events WHERE uuid = ?').run(gone ?? '');
  db.close();
  await tick(SEND_EVERY_MS);
  assert.deepEqual(sent[1]?.uuids, [kept]);
});

test('each event of an answer takes its own result; one the answer leaves out is unconfirmed, and a retry goes again (#761)', async (t) => {
  const { telemetry, reply, tick, states, sent } = await started(t);
  const results = ['ok', 'warning', 'drop', 'retry', undefined];
  reply(({ uuids }) => Response.json({ results: Object.fromEntries(uuids.flatMap((uuid, n) => (results[n] === undefined ? [] : [[uuid, { result: results[n] }]]))) }));
  telemetry.choose(true);
  for (const _ of results) telemetry.record(FACT);
  await tick(SEND_EVERY_MS);
  assert.deepEqual(states().reverse(), ['sent', 'sent', 'rejected', 'pending', 'unconfirmed']);
  await tick(SEND_EVERY_MS);
  assert.deepEqual(sent[1]?.uuids, [sent[0]?.uuids[3]]);
});

test('a refused token stops sending for good, a spent quota for an hour, and any other refusal only costs its events (#761)', async (t) => {
  for (const [code, wait] of [[401, undefined], [402, 3_600_000], [400, SEND_EVERY_MS]] as const) {
    await t.test(String(code), async (sub) => {
      const { telemetry, reply, tick, states, sent } = await started(sub);
      reply(status(code));
      telemetry.choose(true);
      telemetry.record(FACT);
      await tick(SEND_EVERY_MS);
      assert.deepEqual(states(), ['rejected']);
      for (let n = 0; n < FULL - 1; n += 1) telemetry.record(FACT);
      await tick((wait ?? 10 * 3_600_000) - 1);
      assert.equal(sent.length, 1);
      await tick(1);
      assert.equal(sent.length, wait === undefined ? 1 : 2);
    });
  }
});

test('a no aborts the request under way, deletes what never left and marks what did; a late answer changes nothing (#761)', async (t) => {
  const { home, telemetry, reply, tick, states, sent } = await started(t);
  reply(({ signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => { reject(new Error('aborted')); }); }));
  telemetry.choose(true);
  telemetry.record(FACT);
  await tick(SEND_EVERY_MS);
  telemetry.record(FACT);
  const { installId } = telemetry.info();
  assert.deepEqual(telemetry.choose(false), { status: { state: 'disabled', reason: 'user_opt_out' }, installId, stored: 1 });
  assert.equal(sent[0]?.signal.aborted, true);
  telemetry.record(FACT);
  await tick(3_600_000);
  assert.deepEqual([states(), sent.length], [['unconfirmed'], 1]);
  assert.equal(readChoice(home, fakeLog().log)?.choice, 'off');
  telemetry.choose(true);
  assert.equal(telemetry.info().installId, installId);
});

test('a no whose file cannot be written still stops sending, and says it failed; a yes that cannot be kept is no yes (#761)', async (t) => {
  const { home, telemetry, tick, sent } = await started(t);
  const breakHome = async (): Promise<void> => { await rm(join(home, TELEMETRY_FILE), { force: true }); await mkdir(join(home, TELEMETRY_FILE, 'in-the-way'), { recursive: true }); };
  await breakHome();
  assert.throws(() => telemetry.choose(true));
  assert.deepEqual(telemetry.info().status, { state: 'pending' });
  rmSync(join(home, TELEMETRY_FILE), { recursive: true });
  telemetry.choose(true);
  telemetry.record(FACT);
  await breakHome();
  assert.throws(() => telemetry.choose(false));
  assert.deepEqual(telemetry.info().status, { state: 'disabled', reason: 'user_opt_out' });
  await tick(3_600_000);
  assert.equal(sent.length, 0);
});

const sessionOf = (telemetry: Telemetry): unknown => (JSON.parse(telemetry.page().entries[0]?.payload ?? '{}') as { properties?: { hive_session?: string } }).properties?.hive_session;

test('erase leaves no id, no salt and no history, and nothing of the next yes ties its new id to the old one (#761)', async (t) => {
  const { home, telemetry } = await started(t);
  const { installId } = telemetry.choose(true);
  telemetry.record(FACT);
  const session = sessionOf(telemetry);
  assert.deepEqual(telemetry.erase(), { status: { state: 'disabled', reason: 'user_opt_out' }, stored: 0 });
  assert.doesNotMatch(await readFile(join(home, TELEMETRY_FILE), 'utf8'), /installId|salt/);
  assert.notEqual(telemetry.choose(true).installId, installId);
  telemetry.record(FACT);
  assert.ok(session !== undefined && sessionOf(telemetry) !== undefined);
  assert.notEqual(sessionOf(telemetry), session);
});

test('a no and a deletion are saved even when the history cannot be written, and what is left never goes (#761)', async (t) => {
  for (const stop of [(one: Telemetry) => one.choose(false), (one: Telemetry) => one.erase()]) {
    await t.test(stop.toString(), async (sub) => {
      const { home, store, telemetry, sent, tick } = await started(sub);
      telemetry.choose(true);
      telemetry.record(FACT);
      for (const method of ['drop', 'clear'] as const) sub.mock.method(store, method, () => { throw new Error('disk full'); });
      assert.throws(() => stop(telemetry), /disk full/);
      const saved = readChoice(home, fakeLog().log);
      assert.equal(saved?.choice, 'off');
      assert.equal(telemetry.info().installId, saved?.installId); // a deletion that failed still shows the id
      await tick(SEND_EVERY_MS);
      assert.deepEqual([telemetry.info().stored, sent.length], [1, 0]);
    });
  }
});

test('a block refuses a yes and records nothing, whatever the saved answer; the history still goes (#761)', async (t) => {
  const { telemetry, tick, sent } = await started(t, { block: 'ci' }, (home, store) => {
    writeChoice(home, optIn(undefined, NOW));
    store.add({ uuid: randomUUID(), payload: '{}' });
  });
  assert.throws(() => telemetry.choose(true), (err) => err instanceof TelemetryRefused && err.reason === 'ci');
  telemetry.record(FACT);
  await tick(3_600_000);
  assert.deepEqual([telemetry.info().stored, sent.length], [1, 0]);
  assert.equal(telemetry.erase().stored, 0);
});

test('the eleventh yes of one daemon is refused (#761)', async (t) => {
  const { telemetry } = await started(t);
  for (let n = 0; n < MAX_OPT_INS; n += 1) {
    telemetry.choose(true);
    telemetry.choose(true); // already on: not another yes
    telemetry.choose(false);
  }
  assert.throws(() => telemetry.choose(true), (err) => err instanceof TelemetryRefused && err.reason === 'too_many');
});

test('a start sends what the last daemon left, under the same uuid; close sends nothing (#761)', async (t) => {
  const uuid = randomUUID();
  const { telemetry, tick, sent } = await started(t, {}, (home, store) => {
    writeChoice(home, optIn(optOut(undefined, NOW), NOW));
    store.add({ uuid, payload: JSON.stringify({ uuid }) });
  });
  await tick(SEND_EVERY_MS);
  assert.deepEqual(sent[0]?.uuids, [uuid]);
  telemetry.record(FACT);
  telemetry.close();
  telemetry.close();
  telemetry.record(FACT); // after the stop: ignored, never a throw
  await tick(3_600_000);
  assert.equal(sent.length, 1);
});

test('a store that fails turns telemetry off until the next start, with one log line and no throw (#761)', async (t) => {
  const { telemetry, store, lines } = await started(t);
  telemetry.choose(true);
  t.mock.method(store, 'add', () => { throw new Error('disk full'); });
  telemetry.record(FACT);
  telemetry.record(FACT);
  assert.deepEqual(telemetry.info().status, { state: 'disabled', reason: 'store_unavailable' });
  assert.deepEqual(lines, ['ERROR telemetry: off until the next start, its history could not be written: disk full']);
});

test('no log line holds the token, an id or a payload (#761)', async (t) => {
  const { telemetry, reply, tick, lines } = await started(t);
  const { installId } = telemetry.choose(true);
  for (const next of [() => { throw new Error(KEY); }, status(500), status(400)] as Reply[]) {
    reply(next);
    telemetry.record(FACT);
    await tick(600_000);
  }
  assert.ok(lines.length >= 3);
  for (const line of lines) assert.ok(!line.includes(KEY) && !line.includes(String(installId)) && !line.includes('hive.booted'), line);
});

test('NO_TELEMETRY answers like a build with no key (#761)', () => {
  NO_TELEMETRY.record(FACT);
  assert.deepEqual([NO_TELEMETRY.info(), NO_TELEMETRY.page()], [{ status: { state: 'disabled', reason: 'no_key' }, stored: 0 }, { entries: [] }]);
  assert.throws(() => NO_TELEMETRY.choose(true), TelemetryRefused);
});
