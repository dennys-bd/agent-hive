// The processes no activity holds any more (#981): which rows they are, and why each is there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orphansOf, type OrphansFrom } from '../src/health/orphans.js';
import type { PtyOwner } from '../src/health/pty-owners.js';
import type { PtyRecord } from '../src/health/pty-records.js';
import type { ProcessRow } from '../src/health/types.js';

const AT = 1000;
const row = (pid: number, ptyId: string, over: Partial<ProcessRow> = {}): ProcessRow =>
  ({ pid, ppid: 1, startKey: `s${pid}`, startedAt: pid, name: 'node', cpuMs: 0, ram: 10, ptyId, tag: ptyId, ...over });
const record = (id: string, over: Partial<PtyRecord> = {}): PtyRecord => ({ id, machine: 'local', startedAt: 1, exitedAt: 500, activityId: 'a', role: 'session', ...over });
const owner = (id: string): PtyOwner => ({ id, machine: 'local', activityId: 'a', role: 'session', isLive: false });
const from = (rows: ProcessRow[], records: PtyRecord[], over: Partial<OrphansFrom> = {}): OrphansFrom => ({
  table: { at: AT, cores: 4, ram: 0, rows }, cpuOf: () => undefined, records,
  owners: { ptys: [], running: new Set(), worktrees: new Set() }, machine: 'local', platform: 'linux', ...over,
});

test('a row of an ended pty no activity owns is an entry with its start, its role and when it ended, the largest first (#981)', () => {
  const entries = orphansOf(from([row(10, 'E'), row(11, 'E', { ram: 50, tag: undefined })], [record('E')], { cpuOf: ({ pid }) => (pid === 10 ? 2.5 : undefined) }));
  const common = { machine: 'local', name: 'node', ptyId: 'E', role: 'session', why: 'ended', endedAt: 500 };
  assert.deepEqual(entries, [
    { pid: 11, startKey: 's11', startedAt: 11, ram: 50, isProven: false, ...common },
    { pid: 10, startKey: 's10', startedAt: 10, ram: 10, cpu: 2.5, isProven: true, ...common },
  ]);
});

test('on Windows each is proven; a distro\'s has the boot id (#981)', () => {
  const rows = [row(10, 'E', { tag: undefined })];
  assert.equal(orphansOf(from(rows, [record('E')], { platform: 'win32' }))[0].isProven, true);
  const [entry] = orphansOf(from(rows, [record('E', { machine: 'wsl:X' })], { machine: 'wsl:X', table: { at: AT, cores: 4, ram: 0, rows, bootId: 'boot-1' } }));
  assert.deepEqual([entry.machine, entry.bootId, entry.isProven], ['wsl:X', 'boot-1', false]);
});

test('the worktree is gone when its activity was deleted or marked so; not in the checkout, nor while it is there (#981)', () => {
  const whyOf = (over: Partial<PtyRecord>, worktrees: string[] = []) => {
    const [{ why, branch }] = orphansOf(from([row(10, 'E')], [record('E', over)], { owners: { ptys: [], running: new Set(), worktrees: new Set(worktrees) } }));
    return [why, branch];
  };
  assert.deepEqual(whyOf({ branch: 'hive/1-x' }), ['worktreeGone', 'hive/1-x']);
  assert.deepEqual(whyOf({ branch: 'hive/1-x' }, ['b']), ['worktreeGone', 'hive/1-x']);
  assert.deepEqual(whyOf({ branch: 'hive/1-x' }, ['a']), ['ended', undefined]);
  assert.deepEqual(whyOf({}), ['ended', undefined]);
});

test('no entry for a live pty\'s row, an id owned again, or a pty that ended after the table (#981)', () => {
  const rows = [row(10, 'Live'), row(11, 'Asleep'), row(12, 'Dying'), row(13, 'Crashed')];
  const records = [record('Asleep'), record('Dying', { exitedAt: AT }), record('Crashed', { exitedAt: undefined, role: undefined, activityId: undefined })];
  const entries = orphansOf(from(rows, records, { owners: { ptys: [owner('Live'), owner('Asleep')], running: new Set(), worktrees: new Set() } }));
  assert.deepEqual(entries, [{ machine: 'local', pid: 13, startKey: 's13', startedAt: 13, name: 'node', ptyId: 'Crashed', ram: 10, isProven: true, why: 'ended' }]);
});

test('of several starts of one id the latest says the role, the end and the branch (#981)', () => {
  const records = [record('T', { startedAt: 300, exitedAt: 600, role: 'terminal', branch: 'new' }), record('T', { startedAt: 1, exitedAt: 200, branch: 'old' })];
  const [{ role, endedAt, branch }] = orphansOf(from([row(10, 'T')], records));
  assert.deepEqual([role, endedAt, branch], ['terminal', 600, 'new']);
});
