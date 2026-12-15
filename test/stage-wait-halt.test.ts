import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeEvent } from '../src/log.js';
import { reduce } from '../src/orchestrator.js';
import { closeTerminals } from '../src/runs.js';
import { haltWait } from '../src/stage-wait.js';
import { stageStopPath } from '../src/ui/lib/stage-stop.js';
import { STAGE_GONE, type Activity } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { BUILD, DONE, live, polled } from './fixtures/stage-wait.js';

// A wait ends with no transition fired (#1181): the user's Stop or a sleep, its activity deleted, its task closed, or its stage removed.

test('stopWait ends the wait and its approval, the task stopped in its stage with no transition; ignored where nothing waits (#1181)', () => {
  const s = polled().state;
  const { state, effects } = reduce(s, { type: 'stopWait', activityId: live(s)?.id ?? '' });
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait, live(state)?.approval, live(state)?.stopped, live(state)?.error], ['PR', undefined, undefined, true, undefined]);
  assert.deepEqual(effects, []);
  assert.equal(live(reduce(state, { type: 'stopWait', activityId: live(state)?.id ?? '' }).state), live(state));
  assert.equal(describeEvent({ type: 'stopWait', activityId: 'abcdef123456' }), 'stopWait activity=abcdef12');
});

test('haltWait leaves an activity with no wait as it is (#1181)', () => {
  const s = polled().state;
  const halted = haltWait(s, live(s)?.id ?? '');
  assert.equal(haltWait(halted, live(halted)?.id ?? ''), halted);
});

test('closing a task\'s terminals ends its wait with no transition (#1181)', () => {
  const s = polled().state;
  const { state } = closeTerminals(s, s.tasks[0]);
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait, live(state)?.approval], ['PR', undefined, undefined]);
});

test('a save that removes the wait stage places its task by destinationOf, the wait gone and STAGE_GONE named (#861, #1181)', () => {
  const s = polled().state;
  const { state } = reduce(s, { type: 'setStages', flows: flowed([BUILD, DONE], []).flows });
  assert.notEqual(state.tasks[0].stage, 'PR');
  assert.deepEqual([live(state)?.wait, live(state)?.approval], [undefined, undefined]);
  assert.equal(live(state)?.error, `${STAGE_GONE}PR`);
});

test('the Stop of a task in a wait posts to the wait\'s own route (#1181)', () => {
  const activity = { id: 'a b', wait: { stage: 'PR', since: '2026-12-14T00:00:00.000Z', passed: [] } } as unknown as Activity;
  assert.equal(stageStopPath(activity), '/activities/a%20b/wait/stop');
  const ci = { stage: 'PR', since: '2026-12-14T00:00:00.000Z', reran: [] };
  assert.equal(stageStopPath({ ...activity, ci }), '/activities/a%20b/wait/stop', 'a wait checking ci stops whole (#1183)');
});
