import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProcessTables, type ProcessTables } from '../src/health/processes.js';
import type { HealthOwners, PtyOwner } from '../src/health/pty-owners.js';
import type { Asked, ProcessesSnapshot, ProcessRow, ProcessTable, PtyRef } from '../src/health/types.js';
import { NO_ORPHANS } from './health-process-io.js';

const NOW = 1_800_000_000_000;
const row = (pid: number, ppid: number, ptyId: string, over: Partial<ProcessRow> = {}): ProcessRow =>
  ({ pid, ppid, startKey: `s${pid}`, startedAt: pid, name: 'node', cpuMs: 0, ram: 10, ptyId, ...over });
const owner = (id: string, over: Partial<PtyOwner> = {}): PtyOwner => ({ id, machine: 'local', activityId: 'a', role: 'session', isLive: true, ...over });

interface Rig { tables: ProcessTables; asked: PtyRef[][]; next: { rows?: ProcessRow[] }; clock: { now: number }; owners: { ptys: PtyOwner[] } }
function rig(ptys: PtyOwner[], rows: ProcessRow[] | undefined, platform: NodeJS.Platform = 'linux'): Rig {
  const asked: PtyRef[][] = [];
  const next = { rows };
  const clock = { now: NOW };
  const owners = { ptys };
  const ask = async ({ ptys: refs }: Asked): Promise<ProcessTable | undefined> => {
    asked.push(refs);
    return next.rows === undefined ? undefined : { at: clock.now, cores: 4, ram: 999, rows: next.rows };
  };
  const tables = createProcessTables({ ask, owners: (): HealthOwners => ({ ptys: owners.ptys, running: new Set(), worktrees: new Set() }), platform, records: () => [], now: () => clock.now });
  return { tables, asked, next, clock, owners };
}
const shape = ({ activities }: ProcessesSnapshot) => activities.map(({ activityId, processes }) => [activityId, processes.map(({ pid, role, isChild }) => [pid, role, isChild])]);

test('an activity lists its agent, its shell and its command before their children, without the wrappers, and its sums are its rows\' (#978)', async () => {
  const { tables, asked } = rig(
    [owner('S', { root: 10 }), owner('T', { root: 20, role: 'terminal' }), owner('C', { root: 30, role: 'command' }), owner('B', { activityId: 'b' })],
    [row(10, 1, 'S', { name: 'sh' }), row(12, 11, 'S'), row(11, 10, 'S', { name: 'claude' }), row(13, 1, 'S'), row(20, 1, 'T'), row(21, 20, 'T'), row(30, 1, 'C'), row(31, 30, 'C')],
  );
  const snapshot = await tables.read();
  assert.deepEqual(shape(snapshot), [['a', [[11, 'session', false], [12, 'session', true], [13, 'session', true], [21, 'terminal', false], [31, 'command', false]]]]);
  const [{ processes, ram, cpu }] = snapshot.activities;
  assert.deepEqual([snapshot.at, snapshot.ram, ram, cpu], [NOW, 999, 50, undefined], 'a first table has no cpu');
  assert.deepEqual(processes[1], { pid: 12, startedAt: 12, name: 'node', ptyId: 'S', role: 'session', isChild: true, ram: 10 });
  assert.deepEqual(asked, [[{ id: 'S', root: 10 }, { id: 'T', root: 20 }, { id: 'C', root: 30 }, { id: 'B' }]]);
});

test('an entry carries its row\'s ports, and no key when the row has none (#980)', async () => {
  const { tables } = rig([owner('S')], [row(11, 1, 'S', { ports: [3000, 5173] }), row(12, 11, 'S')]);
  const [{ processes }] = (await tables.read()).activities;
  assert.deepEqual(processes.map((entry) => ('ports' in entry ? entry.ports : 'no key')), [[3000, 5173], 'no key']);
});

test('the capture shim is its terminal\'s child, and the agent it started leads its own pty (#978)', async () => {
  const { tables } = rig([owner('T', { root: 10, role: 'terminal' }), owner('S')], [row(10, 1, 'T'), row(11, 10, 'T', { name: 'zsh' }), row(12, 11, 'T', { name: 'sh' }), row(13, 12, 'S', { name: 'claude' })]);
  assert.deepEqual(shape(await tables.read()), [['a', [[11, 'terminal', false], [12, 'terminal', true], [13, 'session', false]]]]);
});

test('what a sleeping session or terminal left is listed as children (#978)', async () => {
  const { tables } = rig([owner('S', { isLive: false })], [row(11, 1, 'S')]);
  assert.deepEqual(shape(await tables.read()), [['a', [[11, 'session', true]]]]);
});

// Git's bin\sh.exe starts a bash.exe that runs the Hive's line; what that bash execs names a parent that is gone
test('on Windows the lead is past the bash that Git\'s launcher starts, and a shell of the user\'s own is the lead (#978)', async () => {
  const ptys = [owner('T', { root: 10, role: 'terminal' })];
  const wrapper = [row(10, 1, 'T', { name: 'sh' }), row(11, 10, 'T', { name: 'bash' })];
  const rows = [...wrapper, row(13, 12, 'T', { name: 'bash' }), row(14, 13, 'T')];
  assert.deepEqual(shape(await rig(ptys, rows, 'win32').tables.read()), [['a', [[13, 'terminal', false], [14, 'terminal', true]]]]);
  assert.deepEqual(shape(await rig(ptys, [...wrapper, row(12, 11, 'T', { name: 'pwsh' })], 'win32').tables.read()), [['a', [[12, 'terminal', false]]]]);
  const waiting = [...wrapper, row(12, 11, 'T', { name: 'bash' }), row(13, 12, 'T', { name: 'claude' }), row(14, 13, 'T', { name: 'bash' })];
  assert.deepEqual(shape(await rig(ptys, waiting, 'win32').tables.read()), [['a', [[13, 'terminal', false], [14, 'terminal', true]]]], 'a fork waits for a native program');
  assert.deepEqual(shape(await rig(ptys, wrapper, 'win32').tables.read()), [['a', [[11, 'terminal', false]]]], 'nothing else runs yet');
});

test('elsewhere the root is the only wrapper: a shell under it is the lead (#978)', async () => {
  const rows = [row(10, 1, 'T', { name: 'sh' }), row(11, 10, 'T', { name: 'bash' }), row(12, 11, 'T')];
  assert.deepEqual(shape(await rig([owner('T', { root: 10, role: 'terminal' })], rows).tables.read()), [['a', [[11, 'terminal', false], [12, 'terminal', true]]]]);
});

test('cpu is the time used between two tables over the machine\'s, by pid and start (#978)', async () => {
  const { tables, next, clock } = rig([owner('S')], [row(1, 0, 'S', { cpuMs: 1000 }), row(2, 1, 'S', { cpuMs: 500 }), row(3, 1, 'S', { cpuMs: 900 })]);
  await tables.read();
  clock.now += 5000;
  next.rows = [row(1, 0, 'S', { cpuMs: 6000 }), row(2, 1, 'S', { cpuMs: 900, startKey: 'another' }), row(3, 1, 'S', { cpuMs: 800 }), row(4, 1, 'S', { cpuMs: 9 })];
  const [{ processes, cpu }] = (await tables.read()).activities;
  assert.deepEqual(processes.map((entry) => entry.cpu), [25, undefined, undefined, undefined], 'a reused pid, a smaller time and a new process have none');
  assert.equal(cpu, 25);
  clock.now += 30_001;
  assert.equal((await tables.read()).activities[0].cpu, undefined, 'an average of a closed sidebar is no cpu of now');
});

test('a table serves 3 s, and requests during a read share it (#978)', async () => {
  const { tables, asked, clock } = rig([owner('S')], [row(1, 0, 'S')]);
  const [one, two] = await Promise.all([tables.read(), tables.read()]);
  assert.deepEqual(one, two);
  clock.now += 2999;
  await tables.read();
  assert.equal(asked.length, 1);
  clock.now += 1;
  await tables.read();
  assert.equal(asked.length, 2);
});

test('a failed read has no time and no activity, and the table before it stays the baseline (#978)', async () => {
  const { tables, next, clock } = rig([owner('S')], [row(1, 0, 'S', { cpuMs: 0 })]);
  await tables.read();
  clock.now += 5000;
  next.rows = undefined;
  assert.deepEqual(await tables.read(), { activities: [], orphans: NO_ORPHANS });
  clock.now += 5000;
  next.rows = [row(1, 0, 'S', { cpuMs: 4000 })];
  assert.equal((await tables.read()).activities[0].cpu, 10);
});

test('a pty nobody owns by the time of the answer is dropped (#978)', async () => {
  const { tables, owners } = rig([owner('S')], [row(1, 0, 'S')]);
  const reading = tables.read();
  owners.ptys = [];
  assert.deepEqual(await reading, { at: NOW, ram: 999, activities: [], orphans: NO_ORPHANS });
});

test('after expire() the next read takes a new table, even while an older one is still being read (#981)', async () => {
  const { tables, asked } = rig([owner('S')], [row(1, 0, 'S')]);
  await tables.read();
  tables.expire();
  await tables.read();
  await tables.read();
  assert.equal(asked.length, 2, 'the new one is fresh again');
  tables.expire();
  const early = tables.read();
  tables.expire(); // what it reads may still show what was ended meanwhile
  await Promise.all([early, tables.read()]);
  assert.equal(asked.length, 4);
});
