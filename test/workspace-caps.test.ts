import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf, taskOfWorker } from '../src/activities.js';
import type { LegacyStage } from '../src/config-migrate.js';
import { initialState, reduce, type Reduced } from '../src/orchestrator.js';
import type { Item, State, Task, Worker } from '../src/types.js';
import { stageWorkerCount, workspaceWorkerCount } from '../src/worker-count.js';
import { chained, move } from './fakes.js';
import { activityIdOf, withWork, type WithWork, workId } from './fixtures/work.js';

// A workspace's own cap (#1401), beside the stage's and the global one: each is checked on its own, so the smallest wins.
const STAGES: LegacyStage[] = [
  { name: 'spec', from: { board: ['Backlog'] }, onFinish: { board: [move('Ready')] }, prompt: '/hive-spec {url}' },
  { name: 'build', from: { board: ['Ready'] }, prompt: '/hive-build {url}', session: 'continue' },
  { name: 'review', from: { board: ['In review'] } },
];
const RUN = 'aaaaaaaa-0000-4000-8000-000000000009';
const idOf = (n: number): string => `board:item${n}`;
const item = (n: number, extra: Partial<Item> = {}): Item => ({ itemId: idOf(n), id: String(n), title: `Task ${n}`, body: '', url: `https://github.com/o/r/issues/${n}`, source: 'board', ...extra });
const waiting = (n: number, stage: string, workspace: string | undefined = 'hive'): Task => ({ item: item(n), stage, boardColumn: stage, auto: true, workspace });
/** Two workspaces, no source default: a task is where it says. */
const hive = (max: number, workspaceCaps: Record<string, number>, tasks: Task[], stages: LegacyStage[] = STAGES): State =>
  ({ ...initialState(max), workspaces: ['hive', 'site'], workspaceCaps, syncs: { board: {} }, ...chained(stages), tasks });
const green = (state: State): Reduced => reduce(state, { type: 'setSignal', signal: 'green' }); // any event that fills
const spawned = ({ effects }: Reduced): string[] => effects.flatMap((e) => (e.type === 'spawn' ? [e.task.item.id] : []));
const types = ({ effects }: Reduced): string[] => effects.map((e) => e.type);
const workerOf = (state: State, n: number): string => state.workers.find((w) => taskOfWorker(state, w)?.item.itemId === idOf(n))!.runId!;
const stageEnd = (state: State, ptyId: string): Reduced => // hive_done, then the Stop: what ends a stage
  reduce(reduce(state, { type: 'done', ptyId }).state, { type: 'hook', ptyId, gitlabHosts: [], payload: { hook_event_name: 'Stop' } });

test('a workspace at its cap starts no more and the free workers go to another workspace; the count is taken again after each start (#1401)', () => {
  const tasks = [waiting(1, 'build'), waiting(2, 'build'), waiting(3, 'build'), waiting(4, 'build', 'site')];
  assert.deepEqual(spawned(green(hive(3, {}, tasks))), ['1', '2', '3'], 'no cap: in the Hive\'s order');
  assert.deepEqual(spawned(green(hive(3, { hive: 1 }, tasks))), ['1', '4']);
  assert.deepEqual(spawned(green(hive(3, { hive: 2 }, tasks))), ['1', '2', '4']);
});

test('the global, the stage\'s and the workspace\'s caps each decide when they are the smallest (#1401)', () => {
  const tasks = [1, 2, 3, 4, 5].map((n) => waiting(n, 'build'));
  const cases: [string, number, number, number][] = [['global', 2, 3, 4], ['stage', 4, 2, 3], ['workspace', 4, 3, 2]];
  for (const [why, max, stage, workspace] of cases) {
    const stages = STAGES.map((s) => (s.name === 'build' ? { ...s, maxWorkers: stage } : s));
    assert.deepEqual(spawned(green(hive(max, { hive: workspace }, tasks, stages))), ['1', '2'], why);
  }
});

test('0 starts nothing in the workspace, leaves the others alone and still opens its wait (#1401)', () => {
  assert.deepEqual(spawned(green(hive(2, { hive: 0 }, [waiting(1, 'build'), waiting(2, 'build', 'site')]))), ['2']);
  const stages: LegacyStage[] = [{ name: 'hold', from: {}, action: 'wait', conditions: ['approval'] }];
  const { state } = reduce(hive(1, { hive: 0 }, [waiting(1, 'hold')], stages), { type: 'poll', items: [] });
  assert.ok(activityOf(state, idOf(1))?.wait, 'a wait takes no worker');
});

test('a start by hand, a continue and a restart pass a cap of 0, and the worker each starts counts (#1401)', () => {
  const paused = green(hive(1, { hive: 0 }, [waiting(1, 'spec')])).state;
  const started = reduce(paused, { type: 'start', itemId: idOf(1) });
  assert.deepEqual([spawned(started), workspaceWorkerCount(started.state, 'hive')], [['1'], 1]);
  const ptyId = workerOf(started.state, 1);
  const seen = reduce(started.state, { type: 'hook', ptyId, gitlabHosts: [], payload: { hook_event_name: 'SessionStart', cwd: '/tmp/worktrees/hive-1-task-1' }, branch: 'hive-1-task-1' }).state;
  const idle = reduce(reduce(seen, { type: 'setSignal', signal: 'red' }).state, { type: 'exit', ptyId }).state;
  assert.equal(workspaceWorkerCount(idle, 'hive'), 0);
  const again = reduce(idle, { type: 'continue', activityId: workId(idle, idOf(1)) });
  assert.deepEqual([spawned(again), workspaceWorkerCount(again.state, 'hive')], [['1'], 1]);
  const recorded = reduce(idle, { type: 'stageStarted', activityId: workId(idle, idOf(1)), stage: 'spec', commit: 'a1b2c3d' }).state;
  const restarted = reduce(recorded, { type: 'restart', activityId: workId(recorded, idOf(1)) });
  assert.deepEqual([spawned(restarted), workspaceWorkerCount(restarted.state, 'hive')], [['1'], 1]);
});

test('a worker held for approval counts against its workspace\'s cap (#1401)', () => {
  const held: Worker = { id: 'held', status: 'approval', runId: RUN, activityId: activityIdOf(idOf(9)) };
  const parked: WithWork = { ...waiting(9, 'build'), workerId: 'held', approval: { since: new Date().toISOString() } };
  const state: State = withWork({ ...hive(2, { hive: 1 }, [parked, waiting(1, 'build')]), workers: [held, { id: 'free', status: 'empty' }] }, idOf(9));
  assert.deepEqual(spawned(green(state)), []);
  assert.deepEqual(spawned(green({ ...state, workspaceCaps: { hive: 2 } })), ['1']);
});

test('a commands run and an evaluate run count against their workspace\'s cap (#1401)', () => {
  const commands: LegacyStage = { name: 'checks', from: {}, action: 'commands', commands: ['build'] };
  const evaluate: LegacyStage = { name: 'checks', from: {}, action: 'evaluate', reviewers: [{ agent: 'claude', focus: 'security' }], judge: { agent: 'claude' }, threshold: 7, rubric: 'Meets the spec?' };
  for (const [key, stage] of [['commands', commands], ['evaluate', evaluate]] as const) {
    const { state } = green(hive(3, { hive: 1 }, [waiting(1, 'checks'), waiting(2, 'checks'), waiting(3, 'checks', 'site')], [stage]));
    assert.deepEqual([1, 2, 3].map((n) => activityOf(state, idOf(n))?.[key] !== undefined), [true, false, true], key);
    assert.deepEqual([workspaceWorkerCount(state, 'hive'), workspaceWorkerCount(state, 'site')], [1, 1], key);
  }
});

test('a commands run whose task a save moved to another stage keeps counting in its own stage, and in its workspace (#861, #1401)', () => {
  const stages: LegacyStage[] = [{ name: 'checks', from: {}, action: 'commands', commands: ['build'] }, STAGES[1]];
  const running = green(hive(1, {}, [waiting(1, 'checks')], stages)).state;
  const moved: State = { ...running, tasks: running.tasks.map((c) => ({ ...c, stage: 'build' })) };
  assert.deepEqual([stageWorkerCount(moved, 'checks'), stageWorkerCount(moved, 'build'), workspaceWorkerCount(moved, 'hive')], [1, 0, 1]);
});

test('a free session does not count against its workspace\'s cap (#1401)', () => {
  const session: Worker = { id: 'mine', status: 'working', runId: RUN, activityId: activityIdOf(idOf(9)), freeSession: true };
  const state: State = withWork({
    ...hive(2, { hive: 2 }, [waiting(9, 'build'), waiting(1, 'build'), waiting(2, 'build')]),
    workers: [{ id: 'a', status: 'empty' }, { id: 'b', status: 'empty' }, session],
  }, idOf(9));
  assert.deepEqual(spawned(green(state)), ['1', '2']);
});

test('a worker counts in the workspace its task resolves to: its own over its activity\'s, its source\'s default, its parent\'s; in none once the task left (#1401)', () => {
  const worker: Worker = { id: 'w', status: 'working', runId: RUN, activityId: activityIdOf(idOf(9)) };
  const running = (tasks: Task[], sourceWorkspaces: Record<string, string> = {}): State =>
    withWork({ ...hive(1, {}, tasks), sourceWorkspaces, workers: [worker] }, idOf(9), { workspace: 'hive' });
  const counts = (state: State): number[] => [workspaceWorkerCount(state, 'hive'), workspaceWorkerCount(state, 'site')];
  const { workspace: _workspace, ...unplaced } = waiting(9, 'build');
  assert.deepEqual(counts(running([waiting(9, 'build', 'site')])), [0, 1], 'an activity can keep an older name');
  assert.deepEqual(counts(running([unplaced], { board: 'site' })), [0, 1], 'its source\'s default');
  assert.deepEqual(counts(running([waiting(8, 'review', 'site'), { ...unplaced, item: item(9, { parent: idOf(8) }) }])), [0, 1], 'its parent\'s');
  assert.deepEqual(counts(running([])), [0, 0], 'the task left the Hive');
});

test('a session goes on in place when its own worker was the one filling the cap, and ends when the workspace is at it without that one (#1401)', () => {
  const alone = green(hive(2, { hive: 1 }, [waiting(2, 'spec')])).state;
  assert.deepEqual(types(stageEnd(alone, workerOf(alone, 2))), ['setColumn', 'continue']);
  const two = green(hive(2, {}, [waiting(1, 'build'), waiting(2, 'spec')])).state;
  const ended = stageEnd({ ...two, workspaceCaps: { hive: 1 } }, workerOf(two, 2));
  assert.deepEqual(types(ended), ['kill', 'setColumn', 'forgetScrollback'], 'over the cap: the run ends, and the freed worker takes nothing');
  assert.equal(ended.state.tasks.find((c) => c.item.itemId === idOf(2))?.stage, 'build', 'the task waits in its next stage');
});

test('approving a held worker goes on in place only when its workspace has room (#1401)', () => {
  const gated = STAGES.map((s) => (s.name === 'spec' ? { ...s, approval: true as const } : s));
  const running = green(hive(2, {}, [waiting(1, 'build'), waiting(2, 'spec')], gated)).state;
  const held = stageEnd(running, workerOf(running, 2)).state;
  const approve = (workspaceCaps: Record<string, number>): string[] => types(reduce({ ...held, workspaceCaps }, { type: 'approve', activityId: workId(held, idOf(2)) }));
  assert.deepEqual(approve({ hive: 1 }), ['setColumn', 'release', 'kill']);
  assert.ok(approve({ hive: 2 }).includes('continue'));
});

test('a cap lowered over the running workers stops none, and a raised or removed one starts a waiting task at once (#1401)', () => {
  const save = (state: State, workspaceCaps: Record<string, number>): Reduced =>
    reduce(state, { type: 'setWorkspaces', workspaces: state.workspaces, sourceWorkspaces: {}, commands: {}, workspaceColors: {}, workspaceMachines: {}, workspaceCaps });
  const one = green(hive(3, { hive: 1 }, [waiting(1, 'build'), waiting(2, 'build'), waiting(3, 'build')])).state;
  const raised = save(one, { hive: 2 });
  assert.deepEqual(spawned(raised), ['2']);
  assert.deepEqual(spawned(save(one, {})), ['2', '3']);
  const lowered = save(raised.state, { hive: 1 });
  assert.deepEqual(lowered.effects, []);
  assert.equal(workspaceWorkerCount(lowered.state, 'hive'), 2);
});

test('a workspace named like an Object.prototype key, with no cap, has room (#1401)', () => {
  const state: State = { ...hive(1, {}, [waiting(1, 'build', 'constructor')]), workspaces: ['constructor'] };
  assert.deepEqual(spawned(green(state)), ['1']);
});
