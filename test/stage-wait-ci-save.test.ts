import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../src/orchestrator.js';
import { closeTerminals } from '../src/runs.js';
import { STAGE_GONE, type Stage, type State, type Transition } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { check, pr } from './fixtures/stage-ci.js';
import { approve, BUILD, deepFreeze, DONE, live, PASSED, polled, WAIT } from './fixtures/stage-wait.js';
import { CI_FAILS, ONLY_CI, read, stageOf, typesOf, waiting, WITH_APPROVAL } from './fixtures/stage-wait-ci.js';

// What a save does to a task waiting on ci (#1183): an added condition starts, a removed one goes, and a removed stage leaves nothing behind.

const GREEN = [pr([check('build', 'success')])];
const ONLY_APPROVAL: Partial<Stage> = { conditions: ['approval'] };
const save = (s: State, wait: Partial<Stage>, transitions: Transition[] = [PASSED, CI_FAILS]) =>
  reduce(s, { type: 'setStages', flows: flowed([BUILD, { ...WAIT, ...wait }, DONE], transitions).flows });

test('ci added to a live wait starts its reads, the pending approval kept (#1183)', () => {
  const before = polled([PASSED]).state;
  const { state, effects } = save(before, WITH_APPROVAL);
  assert.deepEqual([live(state)?.ci?.stage, live(state)?.ci?.reran, live(state)?.approval], ['PR', [], live(before)?.approval]);
  assert.deepEqual(effects.filter((e) => e.type === 'ciRead'), [{ type: 'ciRead', activityId: live(before)?.id }]);
});

test('ci removed drops activity.ci and the wait goes on, or fires passed when the rest have passed (#1183)', () => {
  const going = save(read(waiting(), GREEN).state, ONLY_APPROVAL).state;
  assert.deepEqual([stageOf(going), live(going)?.ci, live(going)?.wait?.passed], ['PR', undefined, []]);
  assert.ok(live(going)?.approval);
  assert.equal(stageOf(save(approve(waiting()).state, ONLY_APPROVAL).state), 'Done');
});

test('approval added to a live wait is pending from now, and approving it answers the wait (#1183)', () => {
  const { state, effects } = save(read(waiting({ ...ONLY_CI, conditions: ['ci', 'merge'] }), GREEN).state, WITH_APPROVAL);
  assert.ok(live(state)?.approval);
  assert.deepEqual([live(state)?.wait?.passed, typesOf(effects)], [['ci'], []]);
  assert.equal(stageOf(approve(state).state), 'Done');
});

test('an approval already given stays given, and a save that changes nothing keeps the activity (#1183)', () => {
  const approved = approve(waiting()).state;
  assert.equal(live(save(approved, WITH_APPROVAL).state), live(approved));
  const s = waiting();
  assert.equal(live(save(s, WITH_APPROVAL).state), live(s));
});

test('a wait-for-CI stage turned into a wait starts the wait over, with its own ci, and its passing read fires passed (#1183)', () => {
  const asCi: Stage = { name: 'PR', from: { board: ['PR'] }, action: 'waitForCi', ciChecks: 'all', rerunOnce: false };
  const old = reduce({ ...polled([]).state, ...flowed([BUILD, asCi, DONE], []), activities: [], activityRecords: [] }, { type: 'start', itemId: 'board:item1' }).state;
  const counted = read(old, [pr([check('build', 'pending')])]).state;
  assert.deepEqual([live(counted)?.ci?.total, live(counted)?.wait], [1, undefined]);
  const { state, effects } = save(counted, ONLY_CI);
  assert.deepEqual([live(state)?.wait?.passed, live(state)?.ci?.total, live(state)?.approval], [[], undefined, undefined]);
  assert.deepEqual(typesOf(effects), ['ciRead']);
  assert.equal(stageOf(read(state, GREEN).state), 'Done');
});

test('a removed stage, a closed task and a deleted activity leave neither wait, ci nor approval (#1183)', () => {
  const s = read(waiting(), GREEN).state;
  const gone = reduce(s, { type: 'setStages', flows: flowed([BUILD, DONE], []).flows }).state;
  assert.equal(live(gone)?.error, `${STAGE_GONE}PR`);
  const built = { ...s, activities: s.activities.map((a) => ({ ...a, worktree: '/wt/hive-1-task-1' })) }; // only an activity with a worktree is deleted
  const deleting = reduce(built, { type: 'deletingActivity', activityId: live(s)?.id ?? '' }).state;
  const closed = closeTerminals(s, s.tasks[0]).state;
  for (const state of [gone, deleting, closed]) assert.deepEqual([live(state)?.wait, live(state)?.ci, live(state)?.approval], [undefined, undefined, undefined]);
});

test('a save never writes to the waits it is given (#1183)', () => {
  const frozen = deepFreeze(read(waiting(), GREEN).state);
  for (const wait of [WITH_APPROVAL, ONLY_CI, ONLY_APPROVAL]) save(frozen, wait);
  save(deepFreeze(polled([PASSED]).state), WITH_APPROVAL);
});
