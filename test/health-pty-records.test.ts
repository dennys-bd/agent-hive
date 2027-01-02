// The records of the ptys the Hive started (#981): what the file holds, which ones ended, and when one goes.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { asEnded, createPtyRecords, PRUNE_EVERY_MS, PTY_RECORDS_FILE, type PtyRecord, type PtyRecords, RECORD_TTL_MS } from '../src/health/pty-records.js';
import type { ProcessRow, ProcessTable } from '../src/health/types.js';
import { fakeLog } from './fakes.js';
import { assertMode } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const NOW = 1_800_000_000_000;
const ROW: ProcessRow = { pid: 10, ppid: 1, startKey: 's', startedAt: NOW, name: 'node', cpuMs: 0, ram: 1, ptyId: 'other' };
const seeing = (rows: Partial<ProcessRow>[], bootId?: string): Pick<ProcessTable, 'rows' | 'bootId'> => ({ rows: rows.map((row) => ({ ...ROW, ...row })), ...(bootId === undefined ? {} : { bootId }) });

interface Rig { home: string; records: PtyRecords; lines: string[]; clock: { now: number } }
async function rig(t: TestContext, text?: string): Promise<Rig> {
  const home = await tempDir(t, 'records-');
  if (text !== undefined) await writeFile(join(home, PTY_RECORDS_FILE), text);
  const { log, lines } = fakeLog();
  const clock = { now: NOW };
  return { home, records: createPtyRecords({ home, log, now: () => clock.now }), lines, clock };
}
const saved = async (home: string): Promise<PtyRecord[]> => (JSON.parse(await readFile(join(home, PTY_RECORDS_FILE), 'utf8')) as { records: PtyRecord[] }).records;
const idsOf = (records: readonly PtyRecord[]): string[] => records.map(({ id }) => id);

test('a start, its pid and its exit are in the file after flush(), one record per start, and a failed spawn leaves none (#981)', async (t) => {
  const { home, records, clock } = await rig(t);
  await records.load();
  const first = records.started({ id: 'T', machine: 'local', activityId: 'a', role: 'terminal', branch: 'hive/1-x' });
  first.pid(42, NOW + 5);
  clock.now += 100;
  first.exited();
  records.started({ id: 'T', machine: 'local' }); // the terminal woke in its own id
  records.started({ id: 'F', machine: 'local' }).dropped();
  await records.flush();
  assert.deepEqual(await saved(home), [
    { id: 'T', machine: 'local', activityId: 'a', role: 'terminal', branch: 'hive/1-x', startedAt: NOW + 5, pid: 42, exitedAt: NOW + 100 },
    { id: 'T', machine: 'local', startedAt: NOW + 100 },
  ]);
  await assertMode(t, join(home, PTY_RECORDS_FILE), 0o600);
  assert.deepEqual(records.ended('local'), [], 'an id still live here is no ended one, whatever its older start says');
});

test('after a reload what had no exit is not live, and a second exit changes nothing (#981)', async (t) => {
  const { home, records, clock } = await rig(t);
  records.started({ id: 'A', machine: 'local' });
  const other = records.started({ id: 'B', machine: 'wsl:X' });
  other.exited();
  clock.now += 50;
  other.exited();
  await records.flush();
  const again = createPtyRecords({ home, log: fakeLog().log, now: () => NOW });
  await again.load();
  assert.deepEqual(again.ended('local'), [{ id: 'A', machine: 'local', startedAt: NOW }]);
  assert.deepEqual(again.ended('wsl:X'), [{ id: 'B', machine: 'wsl:X', startedAt: NOW, exitedAt: NOW }]);
});

test('only a pid with a recorded exit gives a span: a pty with none proves none on Windows (#981)', () => {
  const record: PtyRecord = { id: 'A', machine: 'local', startedAt: 1, pid: 7 };
  assert.deepEqual(asEnded({ ...record, exitedAt: 9 }), { id: 'A', span: { pid: 7, from: 1, to: 9 } });
  assert.deepEqual(asEnded(record), { id: 'A' });
});

test('a malformed file is logged and replaced, and a missing one is empty (#981)', async (t) => {
  for (const text of ['{ not json', '{"records":4}']) {
    const { home, records, lines } = await rig(t, text);
    await records.load();
    records.started({ id: 'A', machine: 'local' });
    await records.flush();
    assert.deepEqual([idsOf(await saved(home)), lines], [['A'], ['WARN pty records: the file was not read and starts empty: malformed']]);
  }
  const { records, lines } = await rig(t);
  await records.load();
  assert.deepEqual([records.ended('local'), lines], [[], []]);
});

test('an entry that is no record is dropped alone (#981)', async (t) => {
  const good = { id: 'A', machine: 'local', startedAt: 1 };
  const { records, lines } = await rig(t, JSON.stringify({ records: [{ id: 'B' }, good, { ...good, id: 'C', pid: '7' }, { ...good, id: 'D', role: 'boss' }, null] }));
  await records.load();
  assert.deepEqual([records.ended('local'), lines], [[good], []]);
});

test('a write that fails is logged once until one succeeds, by its code and never with the path (#981)', async (t) => {
  const { home, records, lines } = await rig(t);
  const temp = join(home, `${PTY_RECORDS_FILE}.tmp`);
  await mkdir(temp); // the store's temp file cannot be written over a folder
  const start = async (id: string): Promise<void> => {
    records.started({ id, machine: 'local' });
    await records.flush();
  };
  await start('A');
  await start('B');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^WARN pty records: the file was not written: E[A-Z]+$/);
  await rm(temp, { recursive: true });
  await start('C');
  assert.deepEqual(idsOf(await saved(home)), ['A', 'B', 'C']);
  await rm(join(home, PTY_RECORDS_FILE));
  await mkdir(temp);
  await start('D');
  assert.equal(lines.length, 2, 'a new failure is logged again');
});

test('a record goes past its 7 days only when a good table shows no process of it; a live one never does (#981)', async (t) => {
  const { records, clock } = await rig(t);
  for (const id of ['seen', 'tagged', 'gone']) records.started({ id, machine: 'local' }).exited();
  records.started({ id: 'live', machine: 'local' });
  records.started({ id: 'far', machine: 'wsl:X' }).exited();
  clock.now += RECORD_TTL_MS;
  records.prune('local', seeing([]));
  assert.equal(records.ended('local').length, 3, '7 days exactly is not over them');
  clock.now += 1;
  records.started({ id: 'young', machine: 'local' }).exited();
  records.prune('local', undefined);
  assert.equal(records.ended('local').length, 4, 'a failed table prunes nothing');
  records.prune('local', seeing([{ ptyId: 'seen' }, { ptyId: 'live', tag: 'tagged' }]));
  assert.deepEqual(idsOf(records.ended('local')), ['seen', 'tagged', 'young'], 'a tag under a live pty counts as seen');
  assert.deepEqual(idsOf(records.ended('wsl:X')), ['far'], 'another machine\'s table says nothing of it');
  records.started({ id: 'live', machine: 'local' }).exited();
  assert.ok(!idsOf(records.ended('local')).includes('live'), 'the first start of the id is still live');
});

test('a record with no exit is as old as its start (#981)', async (t) => {
  const { records, clock } = await rig(t, JSON.stringify({ records: [{ id: 'A', machine: 'local', startedAt: NOW - RECORD_TTL_MS }] }));
  await records.load();
  records.prune('local', seeing([]));
  assert.equal(records.ended('local').length, 1);
  clock.now += 1;
  records.prune('local', seeing([]));
  assert.deepEqual(records.ended('local'), []);
});

test('the boot id reaches the live records of its machine that have none, and a table of another boot drops what ended (#981)', async (t) => {
  const { home, records } = await rig(t);
  const first = records.started({ id: 'A', machine: 'wsl:X' });
  records.started({ id: 'B', machine: 'local' });
  records.booted('wsl:X', 'boot-1');
  records.booted('wsl:X', 'boot-2');
  first.exited();
  records.started({ id: 'C', machine: 'wsl:X' }).exited(); // before any sample: it has none
  await records.flush();
  assert.deepEqual((await saved(home)).map(({ id, bootId }) => [id, bootId]), [['A', 'boot-1'], ['B', undefined], ['C', undefined]]);
  records.prune('wsl:X', seeing([], 'boot-1'));
  assert.deepEqual(idsOf(records.ended('wsl:X')), ['A', 'C']);
  records.prune('wsl:X', seeing([], 'boot-2'));
  assert.deepEqual(idsOf(records.ended('wsl:X')), ['C']);
});

test('a machine is due with a record past its days, and not again for 24 h after a try, a failed one included (#981)', async (t) => {
  const { records, clock } = await rig(t);
  records.started({ id: 'A', machine: 'local' }).exited();
  assert.equal(records.isDue('local'), false);
  clock.now += RECORD_TTL_MS + 1;
  assert.deepEqual([records.isDue('local'), records.isDue('wsl:X')], [true, false]);
  records.prune('local', undefined);
  assert.equal(records.isDue('local'), false);
  clock.now += PRUNE_EVERY_MS - 1;
  assert.equal(records.isDue('local'), false);
  clock.now += 1;
  assert.equal(records.isDue('local'), true);
});

test('retain drops what is past its days on a machine no workspace is on (#981)', async (t) => {
  const { records, clock } = await rig(t);
  records.started({ id: 'old', machine: 'wsl:Gone' }).exited();
  records.started({ id: 'kept', machine: 'wsl:X' }).exited();
  clock.now += RECORD_TTL_MS + 1;
  records.started({ id: 'young', machine: 'wsl:Gone' }).exited();
  records.retain(new Set(['local', 'wsl:X']));
  assert.deepEqual([idsOf(records.ended('wsl:Gone')), idsOf(records.ended('wsl:X'))], [['young'], ['kept']]);
});
