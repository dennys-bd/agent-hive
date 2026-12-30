import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { activityOf } from '../src/activities.js';
import { finishBlocker } from '../src/end.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { registerFinishRoute } from '../src/server-finish.js';
import type { TaskRouteDeps } from '../src/server-tasks.js';
import { transitionKey } from '../src/transitions.js';
import { END, type Activity, type Effect, type HiveEvent, type SourceAction, type State, type Task, type Transition } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { activityIdOf, withWork } from './fixtures/work.js';

// #1393: finish, the hand's way to the end for a task outside the flow
const ID = 'board:I1';
const OUTSIDE: Task = { item: { itemId: ID, id: '1', title: 'One', body: '', url: 'https://github.com/acme/r/issues/1', source: 'board' }, boardColumn: 'Ready', auto: true, workspace: 'hive' };
const OUT: Transition = { from: 'fila', to: END, when: 'done', sources: { board: [{ type: 'close' }] } };
const at = (task: Task = OUTSIDE, work: Partial<Activity> = {}, end: SourceAction[] = [], deleteActivity = false): State => withWork({
  ...initialState(0), workspaces: ['hive'], syncs: { board: {} }, ...flowed([{ name: 'fila', from: { board: ['Ready'] } }], [OUT]), tasks: [task], end: { sources: { board: end }, deleteActivity },
}, ID, work);
const finished = (state: State) => reduce(state, { type: 'finishTask', taskId: ID, activityId: activityIdOf(ID) }); // after the route's git
const finish = (state: State) => reduce(state, { type: 'finishTask', taskId: ID });
const actions = (effects: Effect[]) => effects.flatMap((e) => (e.type === 'sourceAction' ? [[e.action.type, e.end]] : []));

test('finishBlocker: a task in a flow unless its end failed, a leaving one, a setup, a run and a deletion (#1393)', () => {
  const blocker = (task: Task, work: Partial<Activity> = {}) => finishBlocker(task, at(task, work));
  assert.equal(blocker(OUTSIDE), undefined);
  assert.equal(blocker({ ...OUTSIDE, stage: 'fila' }), 'inFlow');
  assert.equal(blocker({ ...OUTSIDE, stage: 'fila', ending: transitionKey(OUT) }), undefined);
  assert.equal(blocker({ ...OUTSIDE, leaving: true }), 'leaving');
  assert.equal(blocker(OUTSIDE, { setup: { consoleId: 'c1', rows: [] } }), 'setup');
  assert.equal(blocker(OUTSIDE, { workerId: 'w1' }), 'running');
  assert.equal(blocker(OUTSIDE, { deleting: true }), 'deleting');
});

test('finishing outside the flow runs the end\'s actions; with none the task just leaves; a gone item is never written (#1393)', () => {
  const held = finish(at(OUTSIDE, {}, [{ type: 'close' }, { type: 'archive' }]));
  assert.deepEqual([actions(held.effects), held.state.tasks[0].leaving, held.state.tasks[0].ending], [[['close', 'step'], ['archive', 'last']], true, '']);
  assert.deepEqual(finish(at()).state.tasks, []);
  const gone = finish(at({ ...OUTSIDE, outOfListing: 'gone' }, {}, [{ type: 'close' }]));
  assert.deepEqual([gone.state.tasks, actions(gone.effects)], [[], []]);
});

test('finishing a task whose end failed in a flow runs its transition\'s actions again; one that did not is untouched (#1393)', () => {
  const failed: Task = { ...OUTSIDE, stage: 'fila', ending: transitionKey(OUT) };
  assert.deepEqual(actions(finish(at(failed, { error: 'no rights' }, [{ type: 'archive' }])).effects), [['close', 'step'], ['archive', 'last']]);
  const inFlow = at({ ...OUTSIDE, stage: 'fila' });
  assert.deepEqual(finish(inFlow).state.tasks, inFlow.tasks);
});

test('after git, finishTask drops the activity it was deleting and leaves no old error (#1393)', () => {
  const { state } = finished(at(OUTSIDE, { worktree: '/w', deleting: true, error: 'old' }, [{ type: 'close' }], true));
  assert.deepEqual([activityOf(state, ID)?.worktree, activityOf(state, ID)?.error, state.tasks[0].leaving], [undefined, undefined, true]);
});

test('the deleted activity goes even when the task moved or was renamed while git ran (#1393)', () => {
  const deleting = at(OUTSIDE, { worktree: '/w', deleting: true }, [{ type: 'close' }], true);
  const moved = finished({ ...deleting, tasks: [{ ...OUTSIDE, stage: 'fila' }] });
  assert.deepEqual([actions(moved.effects), activityOf(moved.state, ID)?.deleting, activityOf(moved.state, ID)?.worktree, moved.state.tasks[0].stage], [[], undefined, undefined, 'fila']);
  const renamed = reduce({ ...deleting, end: { sources: { work: [{ type: 'close' }] }, deleteActivity: true } }, { type: 'renameSources', renames: { board: 'work' } }).state;
  const { state, effects } = finished(renamed);
  assert.deepEqual([actions(effects), state.tasks[0].item.itemId, state.tasks[0].leaving, activityOf(state, 'work:I1')?.deleting], [[['close', 'last']], 'work:I1', true, undefined]);
});

test('a finished hive task closes the ref on the task it blocked and counts as a closed child of its parent (#56, #782, #1393)', () => {
  const hive = (n: number, item: Partial<Task['item']> = {}): Task => ({ item: { itemId: `local:${n}`, id: `HIVE-${n}`, title: `T${n}`, body: '', url: '', ...item }, boardColumn: '', auto: false, created: true, workspace: 'hive' });
  const tasks = [hive(1, { parent: 'local:3' }), hive(2), hive(3, { children: ['local:1'] })];
  const state: State = { ...initialState(0), workspaces: ['hive'], ...flowed([{ name: 'fila', from: {} }], []), tasks, localCount: 3, end: { sources: { hive: [{ type: 'close' }] }, deleteActivity: false } };
  const blocked = reduce(state, { type: 'blockerSet', itemId: 'local:2', change: { action: 'add', kind: 'blockedBy', ref: 'HIVE-1' } }).state;
  const { state: after, effects } = reduce(blocked, { type: 'finishTask', taskId: 'local:1' });
  const byId = (id: string): Task | undefined => after.tasks.find((t) => t.item.itemId === id);
  assert.deepEqual([byId('local:1'), actions(effects)], [undefined, []]);
  assert.deepEqual([byId('local:2')?.item.blockers?.blockedBy[0]?.state, byId('local:2')?.item.blockedBy], ['closed', undefined]);
  assert.deepEqual(byId('local:3')?.item.closedChildren, ['local:1']);
});

// The route with no git: machineFor throws, so a request that reached for the disk would be a 500
async function route(t: TestContext, initial: State) {
  let state = initial;
  const events: string[] = [];
  const dispatch = async (event: HiveEvent): Promise<Effect[]> => {
    events.push(event.type);
    const next = reduce(state, event);
    state = next.state;
    return next.effects;
  };
  const machineFor = (): never => { throw new Error('no git here'); };
  const app = express();
  app.use(express.json());
  registerFinishRoute(app, { requireLive: (() => ({ state })) as unknown as TaskRouteDeps['requireLive'], dispatch, machineFor } as unknown as TaskRouteDeps);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => { server.once('listening', () => resolve()); });
  const post = async (id = ID): Promise<[number, unknown]> => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/tasks/${encodeURIComponent(id)}/finish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    return [res.status, await res.json()];
  };
  return { post, events, current: (): State => state };
}

test('POST finish: 404 for an unknown task, 409 with the blocker\'s reason, nothing dispatched (#1393)', async (t) => {
  const cases: [Task, Partial<Activity>, RegExp][] = [
    [{ ...OUTSIDE, stage: 'fila' }, {}, /in a flow/],
    [OUTSIDE, { workerId: 'w1' }, /executando/],
    [OUTSIDE, { deleting: true }, /excluída/],
    [{ ...OUTSIDE, leaving: true }, {}, /saindo/],
    [OUTSIDE, { setup: { consoleId: 'c1', rows: [] } }, /setup/i],
  ];
  for (const [task, work, words] of cases) {
    const { post, events } = await route(t, at(task, work));
    const [status, body] = await post();
    assert.equal(status, 409);
    assert.match((body as { error: string }).error, words);
    assert.deepEqual(events, []);
  }
  assert.equal((await (await route(t, at())).post('board:nope'))[0], 404);
});

test('POST finish with the deletion off leaves the worktree on disk and takes the task out (#1393)', async (t) => {
  const { post, events, current } = await route(t, at(OUTSIDE, { worktree: '/w' }));
  assert.deepEqual([await post(), events, current().tasks], [[200, { removed: true }], ['finishTask'], []]);
});

test('after a source refusal the task stays, without its worktree; a second finish runs no git and the whole list again (#1393)', async (t) => {
  const deleted = finished(at(OUTSIDE, { worktree: '/w', deleting: true }, [{ type: 'close' }], true)).state;
  const refused = reduce(deleted, { type: 'sourceActionFailed', taskId: ID, message: 'no rights', leaving: true }).state;
  assert.deepEqual([refused.tasks[0].leaving, refused.tasks[0].ending, activityOf(refused, ID)?.error], [undefined, '', 'no rights']);
  const { post, events, current } = await route(t, refused);
  assert.deepEqual([await post(), events], [[200, { removed: true }], ['finishTask']]);
  assert.deepEqual([current().tasks[0].leaving, activityOf(current(), ID)?.id === activityIdOf(ID)], [true, false]);
});
