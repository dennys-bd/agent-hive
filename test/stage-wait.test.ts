import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../src/orchestrator.js';
import { settle } from '../src/stage-wait.js';
import { dueActions } from '../src/tasks.js';
import { NO_TRANSITION, WAIT_CONDITIONS } from '../src/types.js';
import { approve, deepFreeze, feedback, ID, listed, live, PASSED, polled } from './fixtures/stage-wait.js';

// A wait stage checking approval (#1181), end to end through reduce: the start, approve, feedback and a manual start after a stop.

test('a task entering a wait stage gets the wait and a pending approval, no worker and no worktree, and is not due again (#1181)', () => {
  const { state } = polled();
  const activity = live(state);
  assert.deepEqual([activity?.wait?.stage, activity?.wait?.passed, Number.isFinite(Date.parse(activity?.wait?.since ?? ''))], ['PR', [], true]);
  assert.ok(activity?.approval, 'the approval is pending from the start');
  assert.equal(state.workers.every((w) => w.status === 'empty'), true, 'waiting holds no worker');
  assert.equal(activity?.worktree, undefined);
  const again = reduce(state, { type: 'poll', source: 'board', items: [listed('PR')] }).state;
  assert.equal(live(again)?.wait?.since, activity?.wait?.since, 'not started twice');
});

test('a task without auto is due in a wait stage: a wait holds no worker (#304, #1181)', () => {
  const entered = polled([]).state;
  const idle = entered.activities.map(({ wait: _wait, approval: _approval, ...rest }) => rest); // as before its start
  const off = { ...entered, tasks: entered.tasks.map((t) => ({ ...t, auto: false })), activities: idle };
  assert.deepEqual(dueActions(off, Date.now(), true).map((t) => t.item.itemId), [ID]);
});

test('approving fires passed: the wait and its approval go and the task moves on (#1181)', () => {
  const { state } = approve(polled().state);
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait, live(state)?.approval, live(state)?.stopped], ['Done', undefined, undefined, undefined]);
});

test('approving with no passed transition stops the task in its stage, naming passed (#1181)', () => {
  const { state } = approve(polled([]).state);
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait, live(state)?.approval, live(state)?.stopped], ['PR', undefined, undefined, true]);
  assert.equal(live(state)?.error, `${NO_TRANSITION}passed`);
});

test('feedback fires the feedback transition with {feedback} in the prompt it hands on, never typed into a session (#1181)', () => {
  const { state, effects } = feedback(polled().state, 'please rename it');
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait, live(state)?.approval], ['Build', undefined, undefined]);
  assert.match(live(state)?.handover?.prompt ?? '', /Fix: please rename it/);
  assert.equal(effects.some((e) => e.type === 'input'), false, 'nothing typed into a pty');
});

test('feedback with no feedback transition stops the task, naming feedback; a manual start waits again with the approval pending (#1181)', () => {
  const stopped = feedback(polled([PASSED]).state).state;
  assert.deepEqual([stopped.tasks[0].stage, live(stopped)?.wait, live(stopped)?.approval, live(stopped)?.stopped], ['PR', undefined, undefined, true]);
  assert.equal(live(stopped)?.error, `${NO_TRANSITION}feedback`);
  const started = reduce(stopped, { type: 'start', itemId: ID }).state;
  assert.deepEqual([live(started)?.wait?.passed, live(started)?.stopped, live(started)?.error], [[], undefined, undefined]);
  assert.ok(live(started)?.approval);
});

test('a show epic in a wait stage gets no approval and no wait (#843, #1181)', () => {
  const { state } = polled(undefined, undefined, undefined, { epic: { follows: 'ahead', switchAt: 'PR', deleteActivity: false } });
  assert.deepEqual([live(state)?.wait, live(state)?.approval], [undefined, undefined]);
});

test('a wait over two conditions keeps waiting once approval passed, and fires passed when the last one passes (#1181)', () => {
  const s = approve(polled(undefined, { conditions: ['approval', 'merge'] }).state).state;
  assert.deepEqual([s.tasks[0].stage, live(s)?.wait?.passed, live(s)?.approval], ['PR', ['approval'], undefined]);
  const back = settle(s, live(s)?.id ?? '', 'approval', 'pending').state;
  assert.deepEqual(live(back)?.wait?.passed, [], 'pending takes a passed condition back');
  const merged = settle(s, live(s)?.id ?? '', 'merge', 'passed').state;
  assert.deepEqual([merged.tasks[0].stage, live(merged)?.wait], ['Done', undefined]);
});

test('settle and the answers never write to their input (#1181)', () => {
  const frozen = deepFreeze(polled().state);
  approve(frozen);
  feedback(frozen);
  assert.doesNotThrow(() => settle(frozen, live(frozen)?.id ?? '', 'approval', 'pending'));
});

test('a wait starts with a session of the user\'s open on the task, whatever its conditions; a delete activity stage still waits for it to close (#1191)', () => {
  const entered = polled([]).state;
  const idle = entered.activities.map(({ wait: _wait, approval: _approval, ...rest }) => rest); // as before its start
  const session = { id: 'w-free', runId: 'p-free', activityId: live(entered)?.id, agent: 'claude' as const, status: 'working' as const, freeSession: true as const };
  const open = { ...entered, activities: idle, workers: [...entered.workers, session] };
  for (const condition of WAIT_CONDITIONS) {
    const stages = open.stages.map((s) => (s.name === 'PR' ? { ...s, conditions: [condition] } : s));
    const { state } = reduce({ ...open, stages }, { type: 'poll', source: 'board', items: [listed('PR')] });
    assert.deepEqual(live(state)?.wait?.passed, [], condition);
  }
  const deleting = open.stages.map((s) => (s.name === 'PR' ? { ...s, action: 'deleteActivity' as const, conditions: undefined } : s));
  assert.deepEqual(dueActions({ ...open, stages: deleting }, Date.now(), true), []);
});
