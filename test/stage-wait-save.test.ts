import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../src/orchestrator.js';
import { transitionKey } from '../src/transitions.js';
import type { Activity, Stage, State, Transition } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { approve, BUILD, DONE, ID, live, PASSED, polled, WAIT } from './fixtures/stage-wait.js';

// A save under a waiting task (#1181): the wait follows what its stage became, so no task is left stuck.

const save = (s: State, wait: Partial<Stage> | Stage, transitions: Transition[] = [PASSED]) =>
  reduce(s, { type: 'setStages', flows: flowed([BUILD, { ...WAIT, ...wait } as Stage, DONE], transitions).flows });

test('a wait stage turned into a prompt stage halts its wait with no transition (#1181)', () => {
  const { state } = save(polled().state, { name: 'PR', from: { board: ['PR'] }, prompt: '/pr', action: undefined, conditions: undefined } as Stage, []);
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait, live(state)?.approval, live(state)?.stopped], ['PR', undefined, undefined, true]);
});

test('a removed condition leaves passed, and passed fires when every remaining one has passed (#1181)', () => {
  const waiting = approve(polled(undefined, { conditions: ['approval', 'merge'] }).state).state;
  assert.deepEqual(live(waiting)?.wait?.passed, ['approval']);
  const { state } = save(waiting, { conditions: ['approval'] });
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait], ['Done', undefined]);
});

test('approval taken off the conditions drops the pending approval and keeps waiting on the rest (#1181)', () => {
  const { state } = save(polled(undefined, { conditions: ['approval', 'merge'] }).state, { conditions: ['merge'] });
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait?.passed, live(state)?.approval], ['PR', [], undefined]);
});

test('a save that changes nothing under a wait keeps the activity as it is (#1181)', () => {
  const s = polled().state;
  assert.equal(live(save(s, {}).state), live(s));
});

test('a prompt stage with approval turned into a wait drops the approval its run left and starts the wait (#1181)', () => {
  const reviewed: Stage = { name: 'PR', from: { board: ['PR'] }, prompt: '/pr', approval: true };
  const waiting = polled().state; // one state: an activity id from another polled() would stop nothing
  const s0 = reduce({ ...waiting, ...flowed([BUILD, reviewed, DONE], [{ from: 'PR', to: 'Done', when: 'approved' }]) }, { type: 'stopWait', activityId: live(waiting)?.id ?? '' }).state;
  const gated = { ...s0, activities: s0.activities.map((a) => (a.id === live(s0)?.id ? { ...a, approval: { since: '2026-12-14T09:00:00.000Z' } } : a)) };
  const { state } = save(gated, {});
  assert.ok(live(state)?.wait, 'the wait started');
  assert.notEqual(live(state)?.approval?.since, '2026-12-14T09:00:00.000Z', 'the approval is the wait\'s own');
  assert.equal(state.tasks.find((t) => t.item.itemId === ID)?.stage, 'PR');
});

test('a save drops a handoff whose transition is gone and starts the wait, after a boot on the old stages or not; one still there stays (#1191)', () => {
  const PROMPT: Stage = { name: 'PR', from: WAIT.from, prompt: '/pr', approval: true };
  const approved: Transition = { from: 'PR', to: 'Done', when: 'approved' };
  const bare = polled().state;
  const holding = (held: Partial<Activity>): State => ({
    ...bare, ...flowed([BUILD, PROMPT, DONE], [approved]), activities: bare.activities.map(({ wait: _wait, approval: _approval, ...rest }) => ({ ...rest, ...held })),
  });
  const typed = { handoffPending: transitionKey(approved) };
  for (const held of [typed, { ...typed, handover: { prompt: 'write it' } }]) {
    for (const before of [holding(held), reduce(holding(held), { type: 'boot' }).state]) {
      const after = live(save(before, {}).state);
      assert.deepEqual([after?.wait?.passed, after?.handoffPending, after?.handover], [[], undefined, undefined]);
    }
  }
  const still = live(save(holding({ handoffPending: transitionKey(PASSED) }), {}).state);
  assert.deepEqual([still?.wait, still?.handoffPending], [undefined, transitionKey(PASSED)], 'the open session is still writing it');
});
