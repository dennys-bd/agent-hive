import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hasTelemetryStore, MAX_ROWS, openTelemetryStore, PAGE_SIZE, readTelemetry, TELEMETRY_DB, type TelemetryStore } from '../src/telemetry-store.js';
import { fakeLog } from './fakes.js';
import { assertMode } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const START = Date.parse('2026-12-19T12:00:00.000Z');
const DAY = 86_400_000;

interface Harness { home: string; store: TelemetryStore; clock: { now: number }; add(payload: string): string }

async function opened(t: TestContext): Promise<Harness> {
  const home = await tempDir(t, 'telemetry-');
  const clock = { now: START };
  const store = await openTelemetryStore(home, fakeLog().log, () => clock.now);
  assert.ok(store !== undefined);
  t.after(() => store.close());
  const add = (payload: string): string => {
    const uuid = randomUUID();
    store.add({ uuid, payload });
    return uuid;
  };
  return { home, store, clock, add };
}
const seen = (store: TelemetryStore): string[] => store.page().entries.map((e) => `${e.payload} ${e.delivery}`);

test('an event is stored with its exact JSON and walks from pending to its answer; the file is owner-only (#761)', async (t) => {
  const { home, store, add } = await opened(t);
  const [a, b] = [add('{"a":1}'), add('{"b":1}')];
  assert.deepEqual(store.pending(10), [{ uuid: a, payload: '{"a":1}' }, { uuid: b, payload: '{"b":1}' }]);
  store.attempt([a, b]);
  store.settle([a], 'sent');
  store.settle([a], 'rejected'); // settled once
  assert.deepEqual([store.pendingCount(), store.count()], [1, 2]);
  assert.deepEqual(store.page().entries[0], { createdAt: '2026-12-19T12:00:00.000Z', delivery: 'pending', payload: '{"b":1}' });
  assert.deepEqual(seen(store), ['{"b":1} pending', '{"a":1} sent']);
  await assertMode(t, join(home, TELEMETRY_DB), 0o600);
});

test('an opt-out deletes what never left, from the files too, and marks what left without an answer (#761)', async (t) => {
  const { home, store, add } = await opened(t);
  const left = add('left');
  store.attempt([left]);
  add('waiting-to-be-dropped');
  store.drop();
  for (const file of readdirSync(home).filter((name) => !name.endsWith('-shm'))) assert.ok(!readFileSync(join(home, file)).includes('waiting-to-be-dropped'), file);
  assert.deepEqual(seen(store), ['left unconfirmed']);
  store.settle([left], 'sent'); // a late answer changes nothing
  assert.deepEqual(seen(store), ['left unconfirmed']);
});

test('pages hold 50, newest first, and the cursor goes on from there; the last has none (#761)', async (t) => {
  const { store, add } = await opened(t);
  for (let n = 1; n <= PAGE_SIZE + 2; n += 1) add(String(n));
  const first = store.page();
  assert.deepEqual([first.entries.length, first.entries[0]?.payload], [PAGE_SIZE, String(PAGE_SIZE + 2)]);
  const last = store.page(first.before);
  assert.deepEqual([last.entries.map((e) => e.payload), last.before], [['2', '1'], undefined]);
});

test('the oldest go past 10,000 rows and 90 days, and an event never attempted after 7 (#761)', async (t) => {
  const { store, clock, add } = await opened(t);
  const sent = add('sent');
  store.attempt([sent]);
  store.settle([sent], 'sent');
  add('unsent');
  clock.now = START + 8 * DAY;
  add('late');
  assert.deepEqual(seen(store), ['late pending', 'sent sent']);
  clock.now = START + 91 * DAY;
  add('new');
  assert.deepEqual(seen(store), ['new pending']);
  for (let n = 0; n < MAX_ROWS; n += 1) add('more');
  assert.equal(store.count(), MAX_ROWS);
  assert.ok(!store.pending(MAX_ROWS).some((e) => e.payload === 'new'));
});

test('clear leaves no event, in the rows or in the files (#761)', async (t) => {
  const { home, store, add } = await opened(t);
  add('a-payload-to-forget');
  store.clear();
  assert.equal(store.count(), 0);
  // the -shm holds an index, never a row, and win32 refuses a read of it while the store is open
  for (const file of readdirSync(home).filter((name) => !name.endsWith('-shm'))) assert.ok(!readFileSync(join(home, file)).includes('a-payload-to-forget'), file);
});

test('clear fails while another process reads the history, and works once it is done (#761)', async (t) => {
  const { home, store, add } = await opened(t);
  add('{"n":1}');
  const reader = new DatabaseSync(join(home, TELEMETRY_DB), { readOnly: true });
  reader.exec('BEGIN');
  reader.prepare('SELECT count(*) FROM events').get();
  assert.throws(() => store.clear(), /being read/);
  assert.equal(store.count(), 1); // nothing half deleted
  reader.close();
  store.clear();
  assert.equal(store.count(), 0);
});

test('a file that is not a database opens nothing, says so once and is left as it is (#761)', async (t) => {
  const home = await tempDir(t, 'telemetry-');
  const text = 'not a database, '.repeat(64);
  await writeFile(join(home, TELEMETRY_DB), text);
  const { log, lines } = fakeLog();
  assert.equal(await openTelemetryStore(home, log), undefined);
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? '', /^ERROR telemetry: telemetry\.sqlite not opened, nothing is sent: /);
  assert.equal(readFileSync(join(home, TELEMETRY_DB), 'utf8'), text);
});

test('readTelemetry reads the events oldest first with the store open and closed, and creates nothing (#761)', async (t) => {
  const empty = await tempDir(t, 'telemetry-');
  assert.deepEqual([await readTelemetry(empty), hasTelemetryStore(empty)], [[], false]);
  const home = await tempDir(t, 'telemetry-');
  const store = await openTelemetryStore(home, fakeLog().log);
  assert.ok(store !== undefined);
  store.add({ uuid: randomUUID(), payload: 'one' });
  store.add({ uuid: randomUUID(), payload: 'two' });
  assert.deepEqual((await readTelemetry(home)).map((e) => e.payload), ['one', 'two']);
  store.close();
  assert.deepEqual((await readTelemetry(home)).map((e) => e.payload), ['one', 'two']);
});
