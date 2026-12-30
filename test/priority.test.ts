import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf, taskOfWorker } from '../src/activities.js';
import type { LegacyStage } from '../src/config-migrate.js';
import { flatten } from '../src/flows.js';
import { initialState, reduce, type Reduced } from '../src/orchestrator.js';
import { candidates, slugFor } from '../src/tasks.js';
import type { Item, PriorityMove, Signal, State, Task } from '../src/types.js';
import { chained, move } from './fakes.js';
import { withWork, workId } from './fixtures/work.js';

// A task's priority (#1394): over the stage and the Hive's order, until it starts or leaves the flow. It never lets a held task start.
const STAGES: LegacyStage[] = [
  { name: 'spec', from: { board: ['Backlog'] }, onFinish: { board: [move('Ready')] }, prompt: '/hive-spec {url}' },
  { name: 'build', from: { board: ['Ready'] }, prompt: '/hive-build {url}', session: 'continue' },
  { name: 'review', from: { board: ['In review'] } },
];
const ID = 'board:item1';
const item = (n: number): Item => ({ itemId: `board:item${n}`, id: String(n), title: `Task ${n}`, body: '', url: `https://github.com/o/r/issues/${n}`, source: 'board' });
const waiting = (n: number, stage: string, extra: Partial<Task> = {}): Task => ({ item: item(n), stage, boardColumn: stage, auto: true, ...extra });
const hive = (signal: Signal, tasks: Task[], stages: LegacyStage[] = STAGES, max = 1): State =>
  ({ ...initialState(max), signal, workspaces: ['hive'], syncs: { board: {} }, ...chained(stages), tasks });
const filled = (state: State): Reduced => reduce(state, { type: 'setBudget', budget: state.budget }); // any event that fills
const spawned = ({ effects }: Reduced): string[] => effects.flatMap((e) => (e.type === 'spawn' ? [e.task.item.id] : []));
const workerOf = (state: State, n: number): string => state.workers.find((s) => taskOfWorker(state, s)?.item.itemId === `board:item${n}`)!.runId!;
const stageEnd = (state: State, ptyId: string): Reduced => // hive_done, then the Stop: what ends a stage
  reduce(reduce(state, { type: 'done', ptyId }).state, { type: 'hook', ptyId, gitlabHosts: [], payload: { hook_event_name: 'Stop' } });
const put = (state: State, n: number, to: PriorityMove): State => reduce(state, { type: 'setPriority', taskId: `board:item${n}`, to }).state;
const order = (state: State): string[] => candidates(state, Date.now()).map((c) => c.item.id);
const priorityOf = (state: State, n = 1): number | undefined => state.tasks.find((c) => c.item.itemId === `board:item${n}`)?.priority;
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
// Task 1 ran spec once and stopped: its session kept, its worker freed by an exit under red
function ranOnce(): State {
  const first = filled(hive('green', [waiting(1, 'spec')])).state;
  const ptyId = workerOf(first, 1);
  const seen = reduce(first, { type: 'hook', ptyId, gitlabHosts: [], payload: { hook_event_name: 'SessionStart', cwd: '/tmp/worktrees/hive-1-task-1' }, branch: 'hive-1-task-1' }).state;
  return reduce(reduce(seen, { type: 'setSignal', signal: 'red' }).state, { type: 'exit', ptyId }).state;
}

test('candidates puts a prioritized task of an earlier stage and flow ahead of every other, and a deprioritized one after every other (#1394)', () => {
  const [spec, build] = STAGES;
  const flows = [{ name: 'main', stages: [spec, build], transitions: [] }, { name: 'side', stages: [{ name: 'ship', from: {}, prompt: '/ship' }], transitions: [] }];
  const state: State = { ...hive('red', [waiting(1, 'build'), waiting(2, 'spec'), waiting(3, 'ship'), waiting(4, 'spec')]), flows, ...flatten(flows) };
  assert.deepEqual(order(state), ['3', '1', '2', '4'], 'the normal order: the later stage first');
  assert.deepEqual(order(put(state, 4, 'first')), ['4', '3', '1', '2']);
  assert.deepEqual(order(put(state, 3, 'last')), ['1', '2', '4', '3']);
});

test('the latest prioritized goes first, the latest deprioritized goes last, and normal gives the task back its place (#1394)', () => {
  const state = hive('red', [1, 2, 3, 4].map((n) => waiting(n, 'build')));
  const first = put(put(state, 3, 'first'), 4, 'first');
  assert.deepEqual(order(first), ['4', '3', '1', '2']);
  const last = put(put(state, 1, 'last'), 2, 'last');
  assert.deepEqual(order(last), ['3', '4', '1', '2']);
  const back = put(first, 4, 'normal');
  assert.deepEqual(order(back), ['3', '1', '2', '4']);
  assert.equal('priority' in back.tasks[3], false, 'the key goes, never a 0');
});

test('a prioritized task that is blocked, not due, held by the signal or over a limit is not started (#1394)', () => {
  const [spec, build, review] = STAGES;
  const held: [string, State][] = [
    ['blocked', hive('green', [waiting(1, 'build', { priority: 1, item: { ...item(1), blockedBy: ['9'] } })])],
    ['not due', hive('green', [waiting(1, 'build', { priority: 1, enteredAt: new Date().toISOString() })], [spec, { ...build, after: '1h' }, review])],
    ['signal', hive('yellow', [waiting(1, 'build', { priority: 1 })])],
    ['limit', hive('green', [waiting(1, 'build', { priority: 1 })], [spec, { ...build, maxWorkers: 0 }, review])],
  ];
  for (const [why, state] of held) assert.deepEqual(spawned(filled(state)), [], why);
});

test('a session that ends its stage gives its worker to a prioritized task that can start, and goes on in place when that task cannot (#1394)', () => {
  const running = filled(hive('green', [waiting(1, 'spec')])).state;
  const withNext = (extra: Partial<Task>): State => ({ ...running, tasks: [...running.tasks, waiting(2, 'spec', { priority: 1, ...extra })] });
  const taken = withNext({});
  assert.deepEqual(spawned(stageEnd(taken, workerOf(taken, 1))), ['2']);
  const blocked = withNext({ item: { ...item(2), blockedBy: ['9'] } });
  assert.deepEqual(stageEnd(blocked, workerOf(blocked, 1)).effects.map((e) => e.type), ['setColumn', 'continue']);
});

test('the priority ends on a start by the fill, a manual start, a continue and a restart (#1394)', () => {
  const byFill = filled(hive('green', [waiting(1, 'build', { priority: 1 })]));
  assert.deepEqual([spawned(byFill), priorityOf(byFill.state)], [['1'], undefined]);
  const byHand = reduce(hive('red', [waiting(1, 'build', { priority: -1 })]), { type: 'start', itemId: ID });
  assert.deepEqual([spawned(byHand), priorityOf(byHand.state)], [['1'], undefined]);
  const idle = put(ranOnce(), 1, 'first');
  assert.equal(priorityOf(idle), 1, 'a stopped task takes one');
  const again = reduce(idle, { type: 'continue', activityId: workId(idle, ID) });
  assert.deepEqual([spawned(again), priorityOf(again.state)], [['1'], undefined]);
  const recorded = reduce(idle, { type: 'stageStarted', activityId: workId(idle, ID), stage: 'spec', commit: 'a1b2c3d' }).state;
  const restarted = reduce(recorded, { type: 'restart', activityId: workId(recorded, ID) });
  assert.deepEqual([spawned(restarted), priorityOf(restarted.state)], [['1'], undefined]);
});

test('the priority ends on a commands and an evaluate stage, which hold a worker (#1394)', () => {
  const commands = filled(hive('green', [waiting(1, 'checks', { priority: 1 })], [{ name: 'checks', from: {}, action: 'commands', commands: ['build'] }])).state;
  assert.ok(activityOf(commands, ID)?.commands);
  assert.equal(priorityOf(commands), undefined);
  const judged: LegacyStage = { name: 'eval', from: {}, action: 'evaluate', reviewers: [{ agent: 'claude', focus: 'security' }], judge: { agent: 'claude' }, threshold: 7, rubric: 'Meets the spec?' };
  const evaluate = filled(hive('green', [waiting(1, 'eval', { priority: 1 })], [judged])).state;
  assert.ok(activityOf(evaluate, ID)?.evaluate);
  assert.equal(priorityOf(evaluate), undefined);
});

test('the priority stays after a slug refusal, a free session, a wait\'s start and a stage change; leaving the flow drops it (#1394)', () => {
  const other: Task = { ...waiting(9, 'review'), item: { ...item(1), itemId: 'board:item9' } };
  const refused = filled(withWork(hive('green', [waiting(1, 'build', { priority: 1 }), other]), 'board:item9', { slug: slugFor(item(1)), worktree: '/w/x' })).state;
  assert.match(activityOf(refused, ID)?.error ?? '', /is used by/);
  assert.equal(priorityOf(refused), 1, 'a refused start');
  const opened = reduce(withWork(hive('red', [waiting(1, 'build', { priority: 1 })]), ID, { worktree: '/w/1' }), { type: 'openSession', activityId: 'a-board:item1' }).state;
  assert.equal(opened.workers.some((w) => w.freeSession), true);
  assert.equal(priorityOf(opened), 1, 'a free session');
  const waits = reduce(hive('green', [waiting(1, 'hold', { priority: 1 })], [{ name: 'hold', from: {}, action: 'wait', conditions: ['approval'] }]), { type: 'poll', items: [] }).state;
  assert.ok(activityOf(waits, ID)?.wait);
  assert.equal(priorityOf(waits), 1, 'a wait takes no worker');
  const idle = hive('red', [waiting(1, 'spec', { priority: 1 })]);
  const moved = reduce(idle, { type: 'moveToStage', taskId: ID, stage: 'build' }).state;
  assert.deepEqual([moved.tasks[0].stage, priorityOf(moved)], ['build', 1]);
  const left = reduce(idle, { type: 'leaveFlow', taskId: ID }).state;
  assert.deepEqual([left.tasks[0].stage, 'priority' in left.tasks[0]], [undefined, false]);
});

test('setPriority changes nothing for an unknown task, a running one, an epic, one leaving or one outside the flow, and never writes to its input (#1394)', () => {
  const running = filled(hive('green', [waiting(1, 'build')])).state;
  const { stage: _stage, ...outside } = waiting(1, 'build');
  const epic = waiting(1, 'build', { item: { ...item(1), epic: { follows: 'behind', switchAt: 'build', deleteActivity: false } } });
  const refused: [string, State][] = [
    ['unknown', hive('red', [waiting(2, 'build')])], ['running', running], ['epic', hive('red', [epic])],
    ['leaving', hive('red', [waiting(1, 'build', { leaving: true })])], ['outside the flow', hive('red', [outside])],
  ];
  for (const [why, state] of refused) assert.equal(put(state, 1, 'first'), state, why);
  const frozen = deepFreeze(hive('green', [waiting(1, 'build', { auto: false }), waiting(2, 'build', { item: { ...item(2), blockedBy: ['9'] } })]));
  const { state, effects } = reduce(frozen, { type: 'setPriority', taskId: ID, to: 'last' });
  assert.deepEqual([priorityOf(state), effects], [-1, []], 'auto off takes one too, and the event starts nothing');
});
