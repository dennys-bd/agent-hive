import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf } from '../src/activities.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { canMoveToStage, enter, leave, seenAgain } from '../src/tasks.js';
import { advance } from '../src/transit.js';
import { transitionKey } from '../src/transitions.js';
import { END, SESSION_RUNNING, type Activity, type Effect, type Stage, type State, type Task, type Transition, type Worker } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { activityIdOf, withWork } from './fixtures/work.js';

// #1393: an end that deletes the activity: git first, then the source, then the task leaves; and what drops an end that failed
const ID = 'board:I1';
const BUILD: Stage = { name: 'Build', from: { board: ['Ready'] }, prompt: '/build {url}' };
const REVIEW: Stage = { name: 'Review', from: { board: ['Review'] } };
const OUT: Transition = { from: 'Build', to: END, when: 'done' };
const KEY = transitionKey(OUT);
const TASK: Task = { item: { itemId: ID, id: '1', title: 'One', body: '', url: 'https://github.com/acme/r/issues/1', source: 'board' }, stage: 'Build', boardColumn: 'Ready', auto: true, workspace: 'hive' };
const WORK: Partial<Activity> = { worktree: '/w', branch: 'hive/1-one', stopped: true };
const at = (task: Task = TASK, work: Partial<Activity> = WORK): State => withWork({
  ...initialState(0), workspaces: ['hive'], syncs: { board: {} }, ...flowed([BUILD, REVIEW], [OUT]), tasks: [task], end: { sources: { board: [{ type: 'close' }] }, deleteActivity: true },
}, ID, work);
const ended = (state: State) => advance(state, state.tasks[0], { trigger: 'done' });
const types = (effects: Effect[]): string[] => effects.map((e) => e.type);
const live = (state: State): Activity | undefined => activityOf(state, ID);

test('the end deletes the activity first, its terminals before git; once git answers it writes the source, and the ok takes the task out (#1393)', () => {
  const terminal = { terminalId: 't1', activityId: activityIdOf(ID), startedAt: '2026-12-30T10:00:00.000Z' };
  const deleting = ended({ ...at(), terminals: [terminal] } as State);
  assert.deepEqual(types(deleting.effects), ['kill', 'dropTerminalFiles', 'deleteActivity'], 'no source write before git');
  assert.deepEqual([deleting.state.tasks[0].stage, deleting.state.tasks[0].ending, deleting.state.tasks[0].leaving, live(deleting.state)?.deleting, live(deleting.state)?.stopped], ['Build', KEY, true, true, true], 'leaving from the deletion on: the end is in flight (#1429)');
  assert.deepEqual(deleting.state.terminals, []);
  const written = reduce(deleting.state, { type: 'activityDeleted', activityId: activityIdOf(ID) });
  assert.deepEqual(types(written.effects), ['sourceAction']);
  assert.deepEqual([live(written.state)?.worktree, written.state.tasks[0].leaving, written.state.tasks[0].ending], [undefined, true, KEY]);
  assert.deepEqual(reduce(written.state, { type: 'closeTask', taskId: ID, confirmed: true }).state.tasks, []);
});

test('nothing moves the task while the end deletes, and one a save moved ends no stage it never ran (#1393)', () => {
  const { state } = ended(at());
  const [task] = state.tasks;
  assert.equal(canMoveToStage(task, state), false);
  assert.equal(reduce(state, { type: 'moveToStage', taskId: ID, stage: 'Review' }).state.tasks[0].stage, 'Build');
  const seen = seenAgain(task, { item: task.item, column: 'Review' }, state.flows, state, '2026-12-30T10:00:00.000Z');
  assert.deepEqual([seen.stage, seen.ending], ['Build', KEY]);
  const on: State = { ...state, ...flowed([BUILD, REVIEW], [OUT, { ...OUT, from: 'Review' }]), tasks: [enter(task, REVIEW)] };
  const after = reduce(on, { type: 'activityDeleted', activityId: activityIdOf(ID) });
  assert.deepEqual([after.effects, after.state.tasks[0].stage, after.state.tasks[0].leaving, live(after.state)?.worktree], [[], 'Review', undefined, undefined]);
});

test('an approve while a delete by hand runs is ignored: no second git on the worktree, and the approval stays (#1393)', () => {
  const approval = { since: '2026-12-30T10:00:00.000Z' };
  const state = { ...at(TASK, { ...WORK, deleting: true, approval }), ...flowed([BUILD, REVIEW], [{ ...OUT, when: 'approved' }]) };
  const { effects, state: after } = reduce(state, { type: 'approve', activityId: activityIdOf(ID) });
  assert.deepEqual([effects, live(after)?.approval], [[], approval]);
  const { deleting: _deleting, ...idle } = live(state)!;
  assert.deepEqual(types(reduce({ ...state, activities: [idle] }, { type: 'approve', activityId: activityIdOf(ID) }).effects), ['deleteActivity']);
});

test('a refused deletion keeps the task in its stage with git\'s error and the arrow it came through (#1393)', () => {
  const failed = reduce(ended(at()).state, { type: 'deleteActivityFailed', activityId: activityIdOf(ID), message: 'has changes' });
  assert.deepEqual([failed.state.tasks[0].stage, failed.state.tasks[0].ending, live(failed.state)?.error, live(failed.state)?.deleting, live(failed.state)?.worktree], ['Build', KEY, 'has changes', undefined, '/w']);
  assert.deepEqual(failed.effects, []);
  assert.equal(failed.state.tasks[0].leaving, undefined, 'the end failed: no boot takes it for one in flight (#1429)');
});

test('a transition gone from the config while git ran adds nothing: the end\'s own actions still go (#1393)', () => {
  const written = reduce({ ...ended(at()).state, ...flowed([BUILD, REVIEW], []) }, { type: 'activityDeleted', activityId: activityIdOf(ID) });
  assert.deepEqual(types(written.effects), ['sourceAction']);
});

test('a free session still running stops the end before any git (#1393)', () => {
  const free: Worker = { id: 'w9', status: 'working', freeSession: true, runId: 'p9', activityId: activityIdOf(ID) };
  const stopped = ended({ ...at(), workers: [free] });
  assert.deepEqual([stopped.effects, live(stopped.state)?.error, stopped.state.tasks[0].ending], [[], SESSION_RUNNING, KEY]);
  assert.equal(stopped.state.tasks[0].leaving, undefined, 'no end is in flight (#1429)');
});

test('a local activity, a show epic and an activity with no worktree are not deleted by the end (#444, #30, #1393)', () => {
  const epic: Task = { ...TASK, item: { ...TASK.item, epic: { follows: 'behind', switchAt: 'Build', deleteActivity: false } } };
  for (const state of [at(TASK, { ...WORK, local: true }), at(epic), at(TASK, { stopped: true })]) assert.deepEqual(types(ended(state).effects), ['sourceAction']);
});

test('a move, leave-flow, a start and another transition drop an end that failed (#1393)', () => {
  const failed: Task = { ...TASK, ending: KEY };
  assert.equal(enter(failed, REVIEW).ending, undefined);
  assert.equal(leave(failed).ending, undefined);
  const started = reduce({ ...at(failed), maxConcurrent: 1, workers: [{ id: 'w1', status: 'empty' }] }, { type: 'start', itemId: ID }).state;
  assert.deepEqual([live(started)?.workerId, started.tasks[0].ending], ['w1', undefined]);
  const on: State = { ...at(failed), ...flowed([BUILD, REVIEW], [{ from: 'Build', to: 'Review', when: 'done' }]) };
  const moved = ended(on).state.tasks[0];
  assert.deepEqual([moved.stage, moved.ending], ['Review', undefined]);
});

// The Review case is in "nothing moves the task while the end deletes"; here the save put the task in another delete-activity stage, whose
// done exit advance would not take for a task still leaving
test('a task a save moved into another delete-activity stage while git ran goes on from it (#1429)', () => {
  const done: Stage = { name: 'Done', from: { board: ['Done'] }, action: 'deleteActivity' };
  const exit: Transition = { from: 'Done', to: END, when: 'done', sources: { board: [{ type: 'archive' }] } };
  const { state } = ended(at());
  const on: State = { ...state, ...flowed([BUILD, done], [OUT, exit]), tasks: [enter(state.tasks[0], done)] };
  const after = reduce(on, { type: 'activityDeleted', activityId: activityIdOf(ID) });
  assert.deepEqual(after.effects.flatMap((e) => (e.type === 'sourceAction' ? [e.action.type] : [])), ['close', 'archive']);
  assert.deepEqual([after.state.tasks[0].leaving, after.state.tasks[0].ending], [true, transitionKey(exit)]);
});
