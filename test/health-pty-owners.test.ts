import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ptyOwners } from '../src/health/pty-owners.js';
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
  const live = (id: string, role: string, root?: number) => ({ id, activityId: 'a', role, isLive: true, ...(root === undefined ? {} : { root }) });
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

test('an activity on a distro is left out: its pids are the distro\'s (#978)', () => {
  const { ptys } = ownersOf({ activities: [activity('a', { machine: 'wsl:Debian' })], workers: [worker('run', 'a', 'working')] });
  assert.deepEqual(ptys, []);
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
