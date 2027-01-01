// A distro's table on the main thread (#979): what differs from the host's, and the join of their answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProcessTables, joined, type ProcessTables } from '../src/health/processes.js';
import type { PtyOwner } from '../src/health/pty-owners.js';
import type { ActivityProcesses, ProcessesSnapshot, ProcessRow, ProcessTable } from '../src/health/types.js';
import { NO_ORPHANS } from './health-process-io.js';

const NOW = 1_800_000_000_000;
const X = 'wsl:X';
const row = (pid: number, ppid: number, ptyId: string, name: string, over: Partial<ProcessRow> = {}): ProcessRow =>
  ({ pid, ppid, startKey: `s${pid}`, startedAt: pid, name, cpuMs: 0, ram: 10, ptyId, ...over });
const owner = (id: string, over: Partial<PtyOwner> = {}): PtyOwner => ({ id, machine: X, activityId: 'a', role: 'session', isLive: true, ...over });

function rig(ptys: PtyOwner[], first: Partial<ProcessTable>): { tables: ProcessTables; next: { table: Partial<ProcessTable> }; clock: { now: number } } {
  const next = { table: first };
  const clock = { now: NOW };
  const ask = async (): Promise<ProcessTable> => ({ at: clock.now, cores: 4, ram: 999, bootId: 'boot-1', rows: [], ...next.table });
  return { tables: createProcessTables({ ask, owners: () => ({ ptys, running: new Set(), worktrees: new Set() }), platform: 'linux', records: () => [], machine: X, now: () => clock.now }), next, clock };
}
const shape = ({ activities }: ProcessesSnapshot) => activities.map(({ activityId, processes }) => [activityId, processes.map(({ pid, role, isChild }) => [pid, role, isChild])]);

test('the wrapper sh is in no row of a session, a terminal or a command, though nobody gave its pid (#979)', async () => {
  const ptys = [owner('S'), owner('T', { role: 'terminal' }), owner('C', { role: 'command' })];
  const rows = [
    row(10, 7, 'S', 'sh'), row(11, 10, 'S', 'claude'), row(12, 11, 'S', 'node'),
    row(20, 8, 'T', 'sh'), row(21, 20, 'T', 'sh'), // the user's own shell may be sh too
    row(30, 9, 'C', 'sh'), row(31, 30, 'C', 'bash'), row(32, 1, 'C', 'sleep'), // its parent ended
  ];
  assert.deepEqual(shape(await rig(ptys, { rows }).tables.read()), [['a', [
    [11, 'session', false], [12, 'session', true], [21, 'terminal', false], [31, 'command', false], [32, 'command', true],
  ]]]);
});

test('a captured session\'s agent leads its own pty, even one named sh: its parent is in the table (#979)', async () => {
  const rows = [row(10, 7, 'T', 'sh'), row(11, 10, 'T', 'bash'), row(12, 11, 'T', 'sh'), row(13, 12, 'S', 'sh')];
  const { tables } = rig([owner('T', { role: 'terminal' }), owner('S')], { rows });
  assert.deepEqual(shape(await tables.read()), [['a', [[11, 'terminal', false], [12, 'terminal', true], [13, 'session', false]]]]);
});

test('what a sleeping pty left keeps its sh: the Hive\'s wrapper ended with it (#979)', async () => {
  const { tables } = rig([owner('T', { role: 'terminal', isLive: false })], { rows: [row(20, 1, 'T', 'sh')] });
  assert.deepEqual(shape(await tables.read()), [['a', [[20, 'terminal', true]]]]);
});

test('a table names its machine and boot, and another boot id drops the cpu baseline (#979)', async () => {
  const { tables, next, clock } = rig([owner('S')], { rows: [row(11, 1, 'S', 'claude', { cpuMs: 0 })] });
  assert.deepEqual((await tables.read()).distros, [{ machine: X, at: NOW, bootId: 'boot-1' }]);
  const cpuAfter = async (cpuMs: number, bootId: string): Promise<number | undefined> => {
    clock.now += 5000;
    next.table = { rows: [row(11, 1, 'S', 'claude', { cpuMs })], bootId };
    return (await tables.read()).activities[0]?.cpu;
  };
  assert.equal(await cpuAfter(4000, 'boot-1'), 20);
  assert.equal(await cpuAfter(8000, 'boot-2'), undefined, 'on WSL 1 a pid and its ticks can repeat after a restart');
  assert.equal(await cpuAfter(12_000, 'boot-2'), 20);
});

test('with no core counted yet there is no cpu, never an infinite one (#979)', async () => {
  const { tables, next, clock } = rig([owner('S')], { cores: 0, rows: [row(11, 1, 'S', 'claude')] });
  await tables.read();
  clock.now += 5000;
  next.table = { cores: 0, rows: [row(11, 1, 'S', 'claude', { cpuMs: 4000 })] };
  assert.equal((await tables.read()).activities[0]?.cpu, undefined);
});

const activity = (activityId: string, pid: number): ActivityProcesses =>
  ({ activityId, ram: 10, processes: [{ pid, startedAt: 1, name: 'claude', ptyId: activityId, role: 'session', isChild: false, ram: 10 }] });
const HOST: ProcessesSnapshot = { at: NOW, ram: 100, activities: [activity('here', 11)], orphans: NO_ORPHANS };
const distro = (name: string, at: number): ProcessesSnapshot => ({ at, ram: 20, activities: [activity(name, 11)], distros: [{ machine: `wsl:${name}`, at, bootId: `boot-${name}` }], orphans: NO_ORPHANS });
const TABLES = [{ machine: 'wsl:X', at: 1, bootId: 'boot-X' }, { machine: 'wsl:Y', at: 2, bootId: 'boot-Y' }];

test('the join adds the totals and keeps the same pid of two distros apart, each under its own activity (#979)', () => {
  assert.deepEqual(joined(HOST, [distro('X', 1), distro('Y', 2)]), {
    at: NOW, ram: 140, activities: [activity('here', 11), activity('X', 11), activity('Y', 11)], distros: TABLES, orphans: NO_ORPHANS,
  });
});

test('with no host table there is no total and no time, and the distros\' activities stay; a distro with none is left out (#979)', () => {
  const unread: ProcessesSnapshot = { activities: [], orphans: NO_ORPHANS };
  assert.deepEqual(joined(unread, [distro('X', 1), distro('Y', 2)]), { activities: [activity('X', 11), activity('Y', 11)], distros: TABLES, orphans: NO_ORPHANS });
  assert.deepEqual(joined(HOST, [unread]), HOST, 'and no distros at all');
});
