import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_OWNERS, ownersOn, ptyOwners } from '../src/health/pty-owners.js';
import { initialState } from '../src/orchestrator.js';
import type { Activity, State, Terminal, Worker } from '../src/types.js';

const activity = (id: string, over: Partial<Activity> = {}): Activity => ({ id, kind: 'task', workspace: 'w', ...over });
const worker = (runId: string, activityId: string, status: Worker['status']): Worker => ({ id: `worker-${runId}`, runId, activityId, status });
const terminal = (terminalId: string, activityId: string, over: Partial<Terminal> = {}): Terminal => ({ terminalId, activityId, startedAt: '', cwd: '', ...over });
const COMMANDS = { stage: 'Checks', at: 0, ptyId: 'stage-run', runId: 'stage-run', failed: [], workerId: 'x', started: [] };
const state = (over: Partial<State>): State => ({ ...initialState(0), ...over });
const ROOTS: Record<string, number> = { run: 1, term: 2, cmd: 3, line: 4, 'stage-run': 5 };
const ownersOf = (over: Partial<State>) => ptyOwners(state(over), (_activity, ptyId) => ROOTS[ptyId]);

test('each live pty has its activity, its role and its root; a captured session has no root (#978)', () => {
  const { ptys } = ownersOf({
    activities: [activity('a', { commands: COMMANDS })],
    workers: [worker('run', 'a', 'working'), worker('captured', 'a', 'waiting'), { id: 'free', status: 'empty' }],
    terminals: [terminal('term', 'a'), terminal('cmd', 'a', { command: 'test' }), terminal('line', 'a', { line: 'ls' })],
  });
  const live = (id: string, role: string, root?: number) => ({ id, machine: 'local', activityId: 'a', role, isLive: true, ...(root === undefined ? {} : { root }) });
  assert.deepEqual(ptys, [
    live('run', 'session', 1), live('captured', 'session'), live('term', 'terminal', 2), live('cmd', 'command', 3), live('line', 'command', 4), live('stage-run', 'command', 5),
  ]);
});

test('a sleeping terminal and a sleeping run stay their activity\'s, not live; a run with no live activity is left out (#978)', () => {
  const { ptys } = ownersOf({
    activities: [activity('a'), activity('local:w', { kind: 'local' })],
    activityRecords: [{ id: 'a', taskIds: ['I1'], sessions: [] }, { id: 'old', taskIds: ['I2'], sessions: [] }],
    terminals: [terminal('term', 'a', { asleep: true })],
    slept: [
      { ptyId: 's1', agent: 'claude', kind: 'session', taskId: 'I1', at: 0 }, { ptyId: 's2', agent: 'claude', kind: 'session', workspace: 'w', at: 0 },
      { ptyId: 's3', agent: 'claude', kind: 'session', taskId: 'I2', at: 0 },
    ],
  });
  assert.deepEqual(ptys.map(({ id, activityId, role, isLive, root }) => [id, activityId, role, isLive, root]), [
    ['term', 'a', 'terminal', false, undefined], ['s1', 'a', 'session', false, undefined], ['s2', 'local:w', 'session', false, undefined],
  ]);
});

test('a pty on a distro says its machine and has no root: the pid the daemon could know is wsl.exe\'s (#979)', () => {
  const owners = ownersOf({
    activities: [activity('a', { machine: 'wsl:Debian' }), activity('b', { machine: 'local' })],
    workers: [worker('run', 'a', 'working')], terminals: [terminal('term', 'b')],
  });
  const onDistro = { id: 'run', machine: 'wsl:Debian', activityId: 'a', role: 'session', isLive: true };
  const here = { id: 'term', machine: 'local', activityId: 'b', role: 'terminal', isLive: true, root: 2 };
  assert.deepEqual(owners.ptys, [onDistro, here]);
  assert.deepEqual(ownersOn(owners, 'wsl:Debian'), { ptys: [onDistro], running: owners.running, worktrees: owners.worktrees });
  assert.deepEqual(ownersOn(owners, 'local').ptys, [here]);
  assert.deepEqual(ownersOn(NO_OWNERS, 'local'), NO_OWNERS);
});

test('running is a working agent, a live command, a commands stage or an evaluate stage; never a wait, an approval or a backoff (#978)', () => {
  const { running } = ownersOf({
    activities: [
      activity('working'), activity('waiting'), activity('approval'), activity('backoff'), activity('shell'), activity('command'), activity('commands', { commands: COMMANDS }),
      activity('evaluate', { evaluate: { stage: 'E', runId: 'e', workerId: 'x', startedAt: '', phase: 'judging' } }),
    ],
    workers: (['working', 'waiting', 'approval', 'backoff'] as const).map((status) => worker(status, status, status)),
    terminals: [terminal('term', 'shell'), terminal('cmd', 'command', { command: 'dev' })],
  });
  assert.deepEqual([...running], ['working', 'command', 'commands', 'evaluate']);
});

test('worktrees has the activities whose own worktree is there: not one marked gone, nor one in the checkout (#981)', () => {
  const { worktrees } = ownersOf({
    activities: [activity('there', { worktree: '/w/1' }), activity('gone', { worktree: '/w/2', worktreeGone: true }), activity('checkout', { local: true }), activity('local:w', { kind: 'local' })],
  });
  assert.deepEqual([...worktrees], ['there']);
});
