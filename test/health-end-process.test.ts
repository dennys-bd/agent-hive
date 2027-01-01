// The end of one process (#981): read again, signalled only on an exact match, and killed only when it stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { END_GRACE_MS, type EndDeps, endProcess } from '../src/health/end-process.js';
import type { EndTarget, ProcessRow, ProcessTable } from '../src/health/types.js';

const TARGET: EndTarget = { pid: 10, startKey: 's10', ptyId: 'E' };
const ROW: ProcessRow = { pid: 10, ppid: 1, startKey: 's10', startedAt: 1, name: 'node', cpuMs: 0, ram: 1, ptyId: 'E', tag: 'E' };
const table = (over: Partial<ProcessRow> = {}, bootId?: string): ProcessTable => ({ at: 1, cores: 1, ram: 1, rows: [{ ...ROW, ...over }], ...(bootId === undefined ? {} : { bootId }) });
const EMPTY: ProcessTable = { at: 1, cores: 1, ram: 1, rows: [] };
const coded = (code: string): Error => Object.assign(new Error(code), { code });

interface Rig { deps: EndDeps; sent: (NodeJS.Signals | 0)[]; slept: { ms: number } }
// tables: one per read. leavesAfter: how many checks find it alive. refuse: the signal the system refuses, and with what
function rig(tables: (ProcessTable | undefined)[], { leavesAfter = 0, refuse, overAt = Number.POSITIVE_INFINITY, platform = 'linux' as NodeJS.Platform }: { leavesAfter?: number; refuse?: [NodeJS.Signals, string]; overAt?: number; platform?: NodeJS.Platform } = {}): Rig {
  const sent: (NodeJS.Signals | 0)[] = [];
  const slept = { ms: 0 };
  let [reads, checks] = [0, 0];
  const deps: EndDeps = {
    platform, isOver: () => slept.ms >= overAt,
    read: async () => tables[reads++] ?? undefined,
    sleep: async (ms) => { slept.ms += ms; },
    signal: (pid, signal) => {
      assert.equal(pid, 10, 'never a group, never another pid');
      if (signal === 0) {
        checks += 1;
        if (checks > leavesAfter) throw coded('ESRCH');
        return;
      }
      if (refuse?.[0] === signal) throw coded(refuse[1]);
      sent.push(signal);
    },
  };
  return { deps, sent, slept };
}
const STAYS = { leavesAfter: Number.POSITIVE_INFINITY };

test('nothing is signalled on a failed table, another start, another boot, no row, another pty\'s row or one not proven (#981)', async () => {
  const cases: [string, ProcessTable | undefined, EndTarget, string][] = [
    ['a failed table', undefined, TARGET, 'failed'], ['another start', table({ startKey: 'later' }), TARGET, 'gone'], ['no row', EMPTY, TARGET, 'gone'],
    ['another boot', table({}, 'boot-2'), { ...TARGET, bootId: 'boot-1' }, 'gone'], ['a live pty\'s now', table({ ptyId: 'L' }), TARGET, 'unproven'],
    ['no tag of its own', table({ tag: undefined }), TARGET, 'unproven'],
  ];
  for (const [what, read, target, outcome] of cases) {
    const { deps, sent } = rig([read]);
    assert.deepEqual([await endProcess(deps, target), sent], [outcome, []], what);
  }
});

test('one that leaves in its time gets no SIGKILL; on Windows the first signal is the end, and no tag is needed (#981)', async () => {
  const { deps, sent, slept } = rig([table({}, 'boot-1')], { leavesAfter: 3 });
  assert.deepEqual([await endProcess(deps, { ...TARGET, bootId: 'boot-1' }), sent, slept.ms], ['ended', ['SIGTERM'], 200]);
  const windows = rig([table({ tag: undefined })], { platform: 'win32' });
  assert.deepEqual([await endProcess(windows.deps, TARGET), windows.sent], ['ended', ['SIGTERM']]);
});

test('one that stays is read again and killed; one replaced, or a zombie with no tag, is not (#981)', async () => {
  const stays = rig([table(), table()], STAYS);
  assert.deepEqual([await endProcess(stays.deps, TARGET), stays.sent, stays.slept.ms], ['ended', ['SIGTERM', 'SIGKILL'], END_GRACE_MS]);
  for (const then of [table({ startKey: 'later' }), EMPTY, table({ tag: undefined })]) {
    const { deps, sent } = rig([table(), then], STAYS);
    assert.deepEqual([await endProcess(deps, TARGET), sent], ['ended', ['SIGTERM']]);
  }
  const unread = rig([table(), undefined], STAYS);
  assert.deepEqual([await endProcess(unread.deps, TARGET), unread.sent], ['failed', ['SIGTERM']], 'it may still run');
});

test('no such process is gone before the SIGTERM and ended after it; any other refusal is a failure (#981)', async () => {
  assert.equal(await endProcess(rig([table()], { refuse: ['SIGTERM', 'ESRCH'] }).deps, TARGET), 'gone');
  assert.equal(await endProcess(rig([table()], { refuse: ['SIGTERM', 'EPERM'] }).deps, TARGET), 'failed');
  assert.equal(await endProcess(rig([table(), table()], { ...STAYS, refuse: ['SIGKILL', 'ESRCH'] }).deps, TARGET), 'ended');
  assert.equal(await endProcess(rig([table(), table()], { ...STAYS, refuse: ['SIGKILL', 'EPERM'] }).deps, TARGET), 'failed');
});

test('past its time neither signal is sent (#981)', async () => {
  const late = rig([table()], { overAt: 0 });
  assert.deepEqual([await endProcess(late.deps, TARGET), late.sent], ['failed', []]);
  const during = rig([table(), table()], { ...STAYS, overAt: END_GRACE_MS });
  assert.deepEqual([await endProcess(during.deps, TARGET), during.sent], ['failed', ['SIGTERM']]);
});
