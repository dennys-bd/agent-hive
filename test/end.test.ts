import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf } from '../src/activities.js';
import { endActions } from '../src/end.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { advance } from '../src/transit.js';
import { transitionKey } from '../src/transitions.js';
import { END, type Effect, type FlowEnd, type SourceAction, type Stage, type State, type Task, type Transition } from '../src/types.js';
import { move } from './fakes.js';
import { flowed } from './fixtures/main-flow.js';
import { withWork } from './fixtures/work.js';

// #1393: a task reaching the end: the transition's actions and the end's, held until the source confirms the last one
const ID = 'board:I1';
const CLOSE: SourceAction = { type: 'close' };
const ARCHIVE: SourceAction = { type: 'archive' };
const REMOVE: SourceAction = { type: 'remove' };
const SESSION = '11111111-1111-4111-8111-111111111111';
const AT = '2026-12-30T10:00:00.000Z';
const BUILD: Stage = { name: 'Build', from: { board: ['Ready'] }, prompt: '/build {url}' };
const TASK: Task = { item: { itemId: ID, id: '1', title: 'One', body: '', url: 'https://github.com/acme/r/issues/1', source: 'board' }, stage: 'Build', boardColumn: 'Ready', auto: true, workspace: 'hive' };
const OUT: Transition = { from: 'Build', to: END, when: 'done' };
interface Setup { arrow?: SourceAction[]; end?: SourceAction[]; stage?: Stage; task?: Task }
const at = ({ arrow, end, stage = BUILD, task = TASK }: Setup = {}): State => {
  const out: Transition = arrow === undefined ? OUT : { ...OUT, sources: { board: arrow } };
  const flowEnd: FlowEnd = { sources: end === undefined ? {} : { board: end }, deleteActivity: false };
  return withWork({ ...initialState(0), workspaces: ['hive'], syncs: { board: {} }, ...flowed([stage], [out]), end: flowEnd, tasks: [task] }, ID);
};
const ended = (state: State) => advance(state, state.tasks[0], { trigger: 'done' });
const actions = (effects: Effect[]) => effects.flatMap((e) => (e.type === 'sourceAction' ? [[e.action.type, e.end]] : []));
const refused = (state: State): State => reduce(state, { type: 'sourceActionFailed', taskId: ID, message: 'no rights', leaving: true }).state;

test('endActions: the arrow\'s then the end\'s, a repeat once, one leaving action last, the end\'s before the arrow\'s (#1393)', () => {
  assert.deepEqual(endActions(undefined, undefined), []);
  assert.deepEqual(endActions([move('Done'), CLOSE], [CLOSE, ARCHIVE]), [move('Done'), CLOSE, ARCHIVE]);
  assert.deepEqual(endActions([CLOSE, ARCHIVE], [REMOVE]), [CLOSE, REMOVE]);
  assert.deepEqual(endActions([CLOSE, ARCHIVE], [move('Done')]), [CLOSE, move('Done'), ARCHIVE]);
  assert.deepEqual(endActions([move('A')], [move('B')]), [move('A'), move('B')], 'two columns are two writes');
});

test('with neither list, or only moves, the task leaves in the same reduction (#1393)', () => {
  assert.deepEqual(ended(at()).state.tasks, []);
  const moved = ended(at({ arrow: [move('Review')], end: [move('Done')] }));
  assert.deepEqual(moved.state.tasks, []);
  assert.deepEqual(moved.effects.map((e) => (e.type === 'setColumn' ? e.column : e.type)), ['Review', 'Done']);
});

test('a close at the end holds the task until the source answers: its ok closes it (#1393)', () => {
  const out = ended(at({ end: [CLOSE] }));
  assert.deepEqual(actions(out.effects), [['close', 'last']]);
  assert.deepEqual([out.state.tasks[0].leaving, out.state.tasks[0].ending], [true, transitionKey(OUT)]);
  assert.deepEqual(reduce(out.state, { type: 'closeTask', taskId: ID, confirmed: true }).state.tasks, []);
});

test('a refused action at the end keeps the task in its stage, with the error and the arrow it came through (#1393)', () => {
  const kept = refused(ended(at({ arrow: [CLOSE], end: [ARCHIVE] })).state);
  assert.deepEqual([kept.tasks[0].leaving, kept.tasks[0].ending, kept.tasks[0].stage, activityOf(kept, ID)?.error], [undefined, transitionKey(OUT), 'Build', 'no rights']);
});

test('every action but the last is a step; the same pair between two stages carries no mark (#1393)', () => {
  assert.deepEqual(actions(ended(at({ arrow: [CLOSE], end: [ARCHIVE] })).effects), [['close', 'step'], ['archive', 'last']]);
  const review: Stage = { name: 'Review', from: { board: ['Review'] } };
  const between: State = { ...at(), ...flowed([BUILD, review], [{ from: 'Build', to: 'Review', when: 'done', sources: { board: [CLOSE, ARCHIVE] } }]) };
  assert.deepEqual(actions(ended(between).effects), [['close', undefined], ['archive', undefined]]);
});

test('an item its source no longer has, and a task created in the Hive, leave at once (#1393)', () => {
  const gone = ended(at({ end: [CLOSE, ARCHIVE], task: { ...TASK, outOfListing: 'gone' } }));
  assert.deepEqual([gone.state.tasks, gone.effects], [[], []]);
  const { source: _source, ...item } = TASK.item;
  const own: State = { ...at({ task: { ...TASK, item, created: true } }), end: { sources: { hive: [CLOSE] }, deleteActivity: false } };
  assert.deepEqual([ended(own).state.tasks, ended(own).effects], [[], []]);
});

test('a clearSession stage forgets its session when the held task leaves, not before (#494, #1393)', () => {
  const state = at({ end: [CLOSE], stage: { ...BUILD, clearSession: true } });
  const worked: State = withWork({ ...state, deleteActivity: { ...state.deleteActivity, transcripts: true } }, ID, { sessionId: SESSION, worktree: '/w' },
    { sessions: [{ id: SESSION, startedAt: AT, stages: ['Build'], agent: 'claude', lastUsedAt: AT }] });
  const out = ended(worked);
  assert.equal(out.effects.some((e) => e.type === 'removeTranscripts'), false, 'a refusal would need the session');
  const closed = reduce(out.state, { type: 'closeTask', taskId: ID, confirmed: true });
  assert.equal(closed.effects.some((e) => e.type === 'removeTranscripts'), true);
});
