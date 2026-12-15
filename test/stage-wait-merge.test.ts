import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordsOf, withRecord } from '../src/activities.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { closedPrsAwaited, settleMerges } from '../src/stage-wait.js';
import { TRIES_OUT, type PrState, type Stage, type State, type Transition } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { approve, base, BUILD, deepFreeze, DONE, FEEDBACK, ID, listed, live, PASSED, polled, WAIT } from './fixtures/stage-wait.js';

// A wait checking merge (#1182), end to end through reduce: judged from the PRs on the task's records, whatever event brought the merge.

const PR = (n: number): string => `https://github.com/o/r/pull/${n}`;
const BOTH: Partial<Stage> = { conditions: ['approval', 'merge'] };
const ONLY: Partial<Stage> = { conditions: ['merge'] };
const MERGED: Transition = { from: 'PR', to: 'Build', when: 'merged' };
const POLL = { type: 'poll' as const, source: 'board', items: [listed('PR')] };

// The task's live record with these PRs, PR 1 first
function withPrs(state: State, ...states: PrState[]): State {
  const record = recordsOf(state, ID)[0];
  assert.ok(record, 'the wait gave the task its record');
  return withRecord(state, { ...record, prs: states.map((s, i) => ({ url: PR(i + 1), state: s })) });
}
const waiting = (wait: Partial<Stage>, transitions: Transition[], ...prs: PrState[]): State => withPrs(polled(transitions, wait).state, ...prs);
const read = (state: State, n: number, pr: PrState) => reduce(state, { type: 'prStates', states: [{ url: PR(n), state: pr }] });
const stageOf = (state: State): string | undefined => state.tasks[0]?.stage;
// The wait stopped by hand and the PR merged since: what a merge while nothing waits leaves
const mergedBefore = (wait: Partial<Stage>, transitions: Transition[]): State => {
  const open = waiting(wait, transitions, 'open');
  return withPrs(reduce(open, { type: 'stopWait', activityId: live(open)?.id ?? '' }).state, 'merged');
};

test('a merge read with the approval pending counts toward passed, and the approval then fires it; the other order fires it on the merge (#1182)', () => {
  const merged = read(waiting(BOTH, [PASSED], 'open'), 1, 'merged');
  assert.deepEqual([stageOf(merged.state), live(merged.state)?.wait?.passed], ['PR', ['merge']]);
  assert.ok(live(merged.state)?.approval, 'the approval is still the user\'s to give');
  assert.equal(stageOf(approve(merged.state).state), 'Done');
  const approved = approve(waiting(BOTH, [PASSED], 'open')).state;
  assert.deepEqual([stageOf(approved), live(approved)?.wait?.passed], ['PR', ['approval']]);
  assert.equal(stageOf(read(approved, 1, 'merged').state), 'Done');
});

test('a merged transition takes the merge at once, the pending approval gone with the wait (#1182)', () => {
  const { state } = read(waiting(BOTH, [PASSED, MERGED], 'open'), 1, 'merged');
  assert.deepEqual([stageOf(state), live(state)?.wait, live(state)?.approval], ['Build', undefined, undefined]);
});

test('the last open PR decides: one of two merged moves nothing, one merged beside one closed passes, closed ones alone or no PR stay pending (#1182)', () => {
  const first = read(waiting(ONLY, [PASSED], 'open', 'open'), 1, 'merged').state;
  assert.deepEqual([stageOf(first), live(first)?.wait?.passed], ['PR', []]);
  assert.equal(stageOf(read(first, 2, 'merged').state), 'Done');
  assert.equal(stageOf(read(first, 2, 'closed').state), 'Done');
  const closed = read(waiting(ONLY, [PASSED], 'open'), 1, 'closed').state;
  assert.deepEqual([stageOf(closed), live(closed)?.wait?.passed], ['PR', []]);
  const none = reduce(polled([PASSED], ONLY).state, POLL).state;
  assert.deepEqual([stageOf(none), live(none)?.wait?.passed], ['PR', []]);
});

test('a PR opened after the merge passed does not take it back (#1182)', () => {
  const merged = read(waiting(BOTH, [PASSED], 'open'), 1, 'merged').state;
  const reopened = reduce(withPrs(merged, 'merged', 'open'), POLL).state;
  assert.deepEqual(live(reopened)?.wait?.passed, ['merge']);
  assert.equal(stageOf(approve(reopened).state), 'Done');
});

test('a PR poll that moves no wait starts nothing and gives no effect (#1182)', () => {
  const { state, effects } = read({ ...waiting(BOTH, [PASSED], 'open'), signal: 'green' }, 1, 'open');
  assert.deepEqual([effects, state.workers.every((w) => w.status === 'empty')], [[], true]);
});

test('a wait started by hand over merged PRs settles in that event, and the prompt stage after it takes a free worker (#1182)', () => {
  const s = { ...mergedBefore(ONLY, [{ ...PASSED, to: 'Build' }]), signal: 'green' as const };
  const { state, effects } = reduce(s, { type: 'start', itemId: ID });
  assert.equal(stageOf(state), 'Build');
  assert.equal(effects.some((e) => e.type === 'spawn'), true);
});

test('a wait a poll starts over merged PRs settles in that poll, and the action stage after it starts there too (#1182)', () => {
  const s = mergedBefore(ONLY, []);
  const after: Stage = { name: 'Sign', from: {}, action: 'wait', conditions: ['approval'] };
  const idle = s.activities.map(({ stopped: _stopped, stoppedAt: _stoppedAt, ...rest }) => rest); // as a task entering the stage
  const flow = flowed([BUILD, { ...WAIT, ...ONLY }, after, DONE], [{ from: 'PR', to: 'Sign', when: 'passed' }]);
  const { state } = reduce({ ...s, ...flow, activities: idle }, POLL);
  assert.deepEqual([stageOf(state), live(state)?.wait?.stage], ['Sign', 'Sign']);
});

test('a merge recorded during a Quit settles at the first poll after the boot (#1182)', () => {
  const quit = read({ ...waiting(ONLY, [PASSED], 'open'), cleanStop: true }, 1, 'merged').state;
  assert.equal(stageOf(quit), 'PR');
  const booted = reduce(quit, { type: 'boot' }).state;
  assert.equal(stageOf(reduce(booted, POLL).state), 'Done');
});

test('a save that adds merge settles a task whose PRs are merged; one that adds a merged transition fires it over a merge already in (#1182)', () => {
  const save = (s: State, wait: Partial<Stage>, transitions: Transition[]): State =>
    reduce(s, { type: 'setStages', flows: flowed([BUILD, { ...WAIT, ...wait }, DONE], transitions).flows }).state;
  const added = save(waiting({}, [PASSED], 'merged'), BOTH, [PASSED]);
  assert.deepEqual([stageOf(added), live(added)?.wait?.passed], ['PR', ['merge']]);
  assert.equal(stageOf(save(added, BOTH, [PASSED, MERGED])), 'Build');
});

test('a save that drops the pending approval and adds a merged transition over a merge already in takes merged, not passed (#1182)', () => {
  const latched = read(waiting(BOTH, [PASSED], 'open'), 1, 'merged').state;
  for (const transitions of [[MERGED], [PASSED, MERGED]]) {
    const { state } = reduce(latched, { type: 'setStages', flows: flowed([BUILD, { ...WAIT, ...ONLY }, DONE], transitions).flows });
    assert.deepEqual([stageOf(state), live(state)?.error], ['Build', undefined]);
  }
});

test('unlinking the last open PR beside a merged one settles the wait (#1182)', () => {
  const { state } = reduce(waiting(ONLY, [PASSED], 'merged', 'open'), { type: 'prUnlinked', taskId: ID, url: PR(2) });
  assert.equal(stageOf(state), 'Done');
});

test('a loop of waits over merged PRs ends its event: the task starts once per stage, and maxTries stops it (#1182)', () => {
  const self = read(waiting(ONLY, [{ ...MERGED, to: 'PR' }], 'open'), 1, 'merged').state;
  assert.equal(stageOf(self), 'PR', 'the stack held');
  const two: Stage = { name: 'Two', from: {}, action: 'wait', conditions: ['merge'] };
  const ring = flowed([BUILD, { ...WAIT, ...ONLY }, two, DONE], [{ from: 'PR', to: 'Two', when: 'passed' }, { from: 'Two', to: 'PR', when: 'passed' }]);
  const round = read({ ...waiting(ONLY, [], 'open'), ...ring }, 1, 'merged').state;
  assert.ok(['PR', 'Two'].includes(stageOf(round) ?? ''), 'the stack held');
  const counted = waiting(ONLY, [{ ...MERGED, to: 'PR', maxTries: 2 }], 'open');
  const spent = [1, 2, 3].reduce((s) => reduce(s, POLL).state, read(counted, 1, 'merged').state);
  assert.deepEqual([stageOf(spent), live(spent)?.stopped, live(spent)?.error], ['PR', true, `${TRIES_OUT}merged · 2`]);
});

test('closedPrsAwaited names the closed PRs of a task whose wait still has merge pending, and no others (#1182)', () => {
  assert.deepEqual(closedPrsAwaited(waiting(ONLY, [PASSED], 'closed', 'open')), [PR(1)]);
  assert.deepEqual(closedPrsAwaited(waiting({}, [PASSED], 'closed')), [], 'the wait checks no merge');
  assert.deepEqual(closedPrsAwaited(read(waiting(BOTH, [PASSED], 'open', 'closed'), 1, 'merged').state), [], 'the merge is in');
  assert.deepEqual(closedPrsAwaited(initialState(1)), []);
});

test('settleMerges returns the same state when nothing moves and never writes to its input (#1182)', () => {
  const pending = deepFreeze(waiting(BOTH, [PASSED, FEEDBACK], 'open'));
  assert.equal(settleMerges(pending).state, pending);
  assert.doesNotThrow(() => settleMerges(deepFreeze(withPrs(polled([PASSED, MERGED], BOTH).state, 'merged'))));
  assert.equal(settleMerges(base()).effects.length, 0);
});
