import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryOf, gatesOf, mergedInterventions, pressGates } from '../../src/benchmark/auto-approve.js';
import { startWatch, type Snapshot } from '../../src/benchmark/watcher.js';
import type { Intervention } from '../../src/types.js';
import { NO_PRESS, snap, task, watchTask } from './fixtures.js';

const AT = '2026-12-01T10:00:00.000Z';
const approval = { approval: { since: AT } };
// The i-th task's record holds a decomposition not written yet (#865) and its stage creates tasks (#1240): its gate goes through the decomposition, not the plain approve
const pendingAt = (s: Snapshot, i: number): Snapshot =>
  ({ ...s, stages: [{ name: s.tasks[i].stage ?? '', from: {}, approval: true, onApprove: ['createTasks'] }], activityRecords: s.activityRecords.map((r, j) => (j === i ? { ...r, result: { decomposition: 'docs/decomposition.md' } } : r)) });

test('gatesOf: every watched task awaiting approval on a stage that is not manual, in seed order, the decomposition told apart (#1090)', () => {
  const watch = startWatch([watchTask(1), watchTask(2), watchTask(3), watchTask(4)]);
  const state = pendingAt(snap([task(1, 'Build'), task(2, 'decompose'), task(3, 'Review'), task(4, 'Spec')], [], [approval, approval, approval, {}]), 1);
  assert.deepEqual(gatesOf(watch, state, ['Review']), [
    { activityId: 'act-1', taskId: 'MON-1', key: 'T1', stage: 'Build', isDecomposition: false },
    { activityId: 'act-2', taskId: 'MON-2', key: 'T2', stage: 'decompose', isDecomposition: true },
  ]);
  assert.equal(gatesOf(watch, { ...state, stages: [] }, ['Review'])[1].isDecomposition, false, 'a stage that does not create tasks is plainly approved (#1240)');
});

test("entryOf: the suggested entry, else the offered one on the run's entry stage, else none (#1090)", () => {
  const entries = [null, { flow: 'main' }, { flow: 'main', stage: 'Spec' }, { flow: 'main', stage: 'Plan' }];
  assert.deepEqual(entryOf({ entries, entry: { flow: 'main' } }, 'Plan'), { flow: 'main' });
  assert.deepEqual(entryOf({ entries }, 'Plan'), { flow: 'main', stage: 'Plan' });
  assert.deepEqual(entryOf({ entries, entry: null }, 'Plan'), { flow: 'main', stage: 'Plan' }, 'null is no suggestion');
  assert.equal(entryOf({ entries }, 'Ghost'), undefined);
  assert.equal(entryOf(undefined, 'Plan'), undefined);
});

test('pressGates refuses a decomposition with nowhere to write it, and writes nothing (#1090)', async () => {
  const written: string[] = [];
  const client = { state: async () => snap([]), setAuto: async () => undefined, setGreen: async () => undefined, interventions: async () => [], ...NO_PRESS, writeDecomposition: async (id: string) => { written.push(id); } };
  const gate = { activityId: 'act-1', taskId: 'MON-1', key: 'T1', stage: 'decompose', isDecomposition: true };
  assert.deepEqual(await pressGates([gate], { client, now: () => new Date(AT), entryStage: 'Spec' }), {
    pressed: [], refused: 'MON-1: its decompose approval was refused: no entry to write the decomposition in',
  });
  assert.deepEqual(written, []);
});

test("mergedInterventions: the daemon's and the run's in time order, one list (#1090)", () => {
  const user: Intervention = { at: '2026-12-01T10:05:00.000Z', action: 'POST /signal', detail: '/signal', by: 'user' };
  const first: Intervention = { at: '2026-12-01T10:01:00.000Z', action: 'approve', detail: 'T1 · Build', by: 'run' };
  const last: Intervention = { ...first, at: '2026-12-01T10:09:00.000Z', detail: 'T2 · Build' };
  assert.deepEqual(mergedInterventions([user], [first, last]), [first, user, last]);
});

test("gatesOf: a wait stage's pending approval is pressed by the run; on a manual stage it waits for a person (#1190)", () => {
  const watch = startWatch([watchTask(1)]);
  const state = snap([task(1, 'PR')], [], [{ ...approval, wait: { stage: 'PR', since: AT, passed: [] } }]);
  assert.deepEqual(gatesOf(watch, state, []), [{ activityId: 'act-1', taskId: 'MON-1', key: 'T1', stage: 'PR', isDecomposition: false }]);
  assert.deepEqual(gatesOf(watch, state, ['PR']), []);
});

test('gatesOf: a wait still held by CI is not pressed, since the route refuses it and a refusal ends the round (#1268)', () => {
  const watch = startWatch([watchTask(1)]);
  const at = (passed: 'ci'[]): Snapshot => ({
    ...snap([task(1, 'PR')], [], [{ ...approval, wait: { stage: 'PR', since: AT, passed } }]),
    stages: [{ name: 'PR', from: {}, action: 'wait', conditions: ['approval', 'ci'] }],
  });
  assert.deepEqual(gatesOf(watch, at([]), []), []);
  assert.deepEqual(gatesOf(watch, at(['ci']), []).map((gate) => gate.stage), ['PR']);
});
