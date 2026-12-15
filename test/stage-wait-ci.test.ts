import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../src/orchestrator.js';
import { NO_TRANSITION, TRIES_OUT, type CiPrRead, type Transition } from '../src/types.js';
import { check, pr, read as ciRead, polled as ciPolled, withPrs, live as ciLive, URL } from './fixtures/stage-ci.js';
import { approve, deepFreeze, FEEDBACK, feedback, ID, live, PASSED, polled } from './fixtures/stage-wait.js';
import { after, CI_FAILS, ciResult, clock, logsIn, ONLY_CI, read, stageOf, typesOf, waiting, WITH_APPROVAL } from './fixtures/stage-wait-ci.js';

// A wait stage checking ci (#1183), end to end through reduce: its start, its ends and what a Stop leaves.

const GREEN = [pr([check('build', 'success')])];
const RUNNING = [pr([check('build', 'success'), check('test', 'pending')])];
const RED = [pr([check('build', 'failure')])];

test('a task entering a wait checking ci reads its CI at once, with no worker; the approval is pending beside it (#1183)', () => {
  const { state, effects } = polled([PASSED], WITH_APPROVAL);
  const activity = live(state);
  assert.deepEqual([activity?.ci?.stage, activity?.ci?.reran, activity?.ci?.since], ['PR', [], activity?.wait?.since]);
  assert.ok(activity?.approval);
  assert.deepEqual(effects.filter((e) => e.type === 'ciRead'), [{ type: 'ciRead', activityId: activity?.id }]);
  assert.equal(state.workers.every((w) => w.status === 'empty'), true);
  assert.equal(live(polled().state)?.ci, undefined, 'a wait that does not check ci reads none');
});

test('checks pass first and the task stays, the approve then fires passed; the other way round the passing read fires it (#1183)', () => {
  const green = read(waiting(), GREEN).state;
  assert.deepEqual([stageOf(green), live(green)?.wait?.passed, ciResult(green)], ['PR', ['ci'], { verdict: 'passed' }]);
  const { state } = approve(green);
  assert.deepEqual([stageOf(state), live(state)?.wait, live(state)?.ci, live(state)?.approval], ['Done', undefined, undefined, undefined]);
  const approved = approve(waiting()).state;
  assert.deepEqual([stageOf(approved), live(approved)?.wait?.passed], ['PR', ['approval']]);
  assert.equal(stageOf(read(approved, GREEN).state), 'Done');
});

test('a running read keeps the counts on activity.ci; a pass drops them, and the same pass again changes nothing (#1183)', () => {
  const running = read(waiting(), RUNNING).state;
  assert.deepEqual([live(running)?.ci?.done, live(running)?.ci?.total, live(running)?.wait?.passed], [1, 2, []]);
  const green = read(running, GREEN).state;
  assert.deepEqual(Object.keys(live(green)?.ci ?? {}).sort(), ['reran', 'since', 'stage']);
  const again = read(green, GREEN);
  assert.deepEqual([live(again.state) === live(green), again.effects], [true, []]);
});

test('a failed check fires ciFailed with the logs in {result.ci.output} and the pending approval gone (#1183)', () => {
  const fetching = read(waiting(), RED);
  assert.deepEqual([stageOf(fetching.state), typesOf(fetching.effects), live(fetching.state)?.ci?.collecting], ['PR', ['ciCollect'], true]);
  const { state } = logsIn(fetching.state, ['build'], 'boom');
  assert.deepEqual([stageOf(state), live(state)?.wait, live(state)?.ci, live(state)?.approval], ['Build', undefined, undefined, undefined]);
  assert.deepEqual(ciResult(state), { verdict: 'failed', output: 'boom' });
  assert.match(live(state)?.handover?.prompt ?? '', /Fix CI: boom/);
});

test('ciFailed counts one try against maxTries, and out of tries the task stops (#1183)', () => {
  const once = { ...CI_FAILS, to: 'PR', maxTries: 1 };
  const first = logsIn(read(waiting(WITH_APPROVAL, [PASSED, once]), RED).state, ['build']).state;
  assert.deepEqual([live(first)?.tryLog?.map((r) => [r.n, r.cause]), live(first)?.wait?.passed], [[[1, 'build']], []], 'the loop waits again');
  const { state } = logsIn(read(first, RED).state, ['build']);
  assert.deepEqual([stageOf(state), live(state)?.error, live(state)?.wait], ['PR', `${TRIES_OUT}ciFailed · 1`, undefined]);
});

test('with no ciFailed transition the task stops naming the checks; a manual start waits afresh (#1183)', () => {
  const { state } = logsIn(read(waiting(WITH_APPROVAL, [PASSED]), RED).state, ['a', 'b', 'c', 'd']);
  assert.deepEqual([stageOf(state), live(state)?.stopped, live(state)?.error, live(state)?.wait, live(state)?.ci], ['PR', true, 'CI failed: a, b, c +1', undefined, undefined]);
  const started = reduce(state, { type: 'start', itemId: ID });
  assert.deepEqual([live(started.state)?.error, live(started.state)?.ci?.reran, typesOf(started.effects)], [undefined, [], ['ciRead']]);
  const unrouted = read(waiting(ONLY_CI, []), GREEN).state;
  assert.equal(live(unrouted)?.error, `${NO_TRANSITION}passed`, 'a pass with no transition keeps its own error');
});

test('rerunOnce re-runs once per head before ciFailed (#1183)', () => {
  const red = [pr([check('build', 'failure', { runId: 11, at: '2100-01-01T00:00:00Z' })])];
  const reran = read(waiting({ ...WITH_APPROVAL, rerunOnce: true }), red);
  assert.deepEqual([typesOf(reran.effects), live(reran.state)?.ci?.reran, stageOf(reran.state)], [['ciRerun'], ['h1'], 'PR']);
  assert.deepEqual(typesOf(read(reran.state, red).effects), ['ciCollect']);
});

test('each merge block fires ciFailed before CI passed, with no re-run and no log fetch (#1183)', () => {
  const blocks: [Partial<CiPrRead>, RegExp][] = [[{ conflicting: true }, /conflicts with main/], [{ behind: true }, /is behind main/], [{ unsigned: ['abc1234'] }, /without a verified signature/]];
  for (const [block, line] of blocks) {
    const { state, effects } = read(waiting(), [{ ...GREEN[0], base: 'main', ...block }]);
    assert.deepEqual([stageOf(state), effects.some((e) => e.type === 'ciCollect' || e.type === 'ciRerun')], ['Build', false]);
    assert.match(JSON.stringify(ciResult(state)), line);
  }
});

test('timeout and queueTimeout each fire ciFailed, by a read and by the clock (#1183)', () => {
  const s = waiting({ ...WITH_APPROVAL, timeout: '30m', queueTimeout: '1h' });
  const ran = [pr([check('build', 'pending', { startedAt: after(s, 0) })])];
  const queued = [pr([check('build', 'pending', { queuedAt: after(s, 0) })])];
  for (const [prs, minutes] of [[ran, 31], [queued, 61]] as const) {
    assert.equal(stageOf(read(s, prs, after(s, minutes)).state), 'Build');
    const known = read(s, prs, after(s, 1)).state;
    assert.equal(stageOf(clock(known, after(s, minutes)).state), 'Build');
    assert.equal(stageOf(clock(known, after(s, 2)).state), 'PR');
  }
});

test('one PR merged beside one closed, none open, passes a wait\'s CI; a wait-for-CI stage still waits for a PR (#1183)', () => {
  const prs = [{ url: URL, state: 'merged' as const }, { url: 'https://github.com/o/r/pull/8', state: 'closed' as const }];
  assert.deepEqual(live(read(withPrs(waiting(), prs), []).state)?.wait?.passed, ['ci']);
  assert.deepEqual(live(read(waiting(), []).state)?.ci?.waitingPr, true, 'no PR yet');
  assert.equal(ciLive(ciRead(withPrs(ciPolled().state, prs), []).state)?.ci?.waitingPr, true);
});

test('stopWait ends the whole wait; stopCi on it changes nothing; logs that answer after the end change nothing (#1183)', () => {
  const fetching = read(waiting(WITH_APPROVAL, [PASSED, FEEDBACK]), RED).state;
  const activityId = live(fetching)?.id ?? '';
  const { state } = reduce(fetching, { type: 'stopWait', activityId });
  assert.deepEqual([live(state)?.wait, live(state)?.ci, live(state)?.approval, live(state)?.stopped], [undefined, undefined, undefined, true]);
  assert.equal(live(reduce(fetching, { type: 'stopCi', activityId }).state), live(fetching));
  const sent = feedback(fetching).state;
  assert.deepEqual([stageOf(sent), live(sent)?.ci], ['Build', undefined]);
  assert.equal(live(logsIn(sent, ['build']).state), live(sent));
});

test('merged ends the wait with no ci left, and logs that answer later change nothing (#1183)', () => {
  const merged: Transition = { from: 'PR', to: 'Done', when: 'merged' };
  const s = withPrs(waiting({ ...ONLY_CI, conditions: ['ci', 'merge'] }, [PASSED, merged]), [{ url: URL, state: 'open' }]);
  const { state } = reduce(read(s, RED).state, { type: 'prStates', states: [{ url: URL, state: 'merged' }] });
  assert.deepEqual([stageOf(state), live(state)?.wait, live(state)?.ci], ['Done', undefined, undefined]);
  assert.equal(live(logsIn(state, ['build']).state), live(state));
});

test('a wait\'s CI rules never write to their input (#1183)', () => {
  const frozen = deepFreeze(waiting({ ...WITH_APPROVAL, rerunOnce: true, queueTimeout: '1m' }));
  for (const prs of [[], GREEN, RUNNING, RED]) read(frozen, prs, after(frozen, 5));
  logsIn(deepFreeze(read(waiting(), RED).state), ['build']);
  read(deepFreeze(read(waiting(), GREEN).state), GREEN);
});
