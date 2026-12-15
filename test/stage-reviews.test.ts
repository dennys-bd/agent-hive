import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFacts } from '../src/fact-derive.js';
import { describeEvent } from '../src/log.js';
import { reduce } from '../src/orchestrator.js';
import { countedUrls } from '../src/stage-reviews.js';
import { loadRecord } from '../src/state-guards.js';
import { NO_TRANSITION, TRIES_OUT, type HiveEvent, type State } from '../src/types.js';
import { approve, deepFreeze, ID, listed, live, PASSED } from './fixtures/stage-wait.js';
import { APP, approved, asking, CHANGES, firedOn, ONLY_REVIEWS, pending, readReviews, SITE, waiting, WITH_APPROVAL, withPrs } from './fixtures/stage-wait-reviews.js';

// A wait stage checking reviews (#1184), end to end through reduce: what passes, what fires and what never fires twice.

const stageOf = (s: State): string | undefined => s.tasks[0]?.stage;
const passedOf = (s: State): string[] | undefined => live(s)?.wait?.passed;
const MR = 'https://gitlab.com/acme/app/-/merge_requests/4';
const POLL = { type: 'poll' as const, source: 'board', items: [listed('PR')] };
const LOOP = { ...CHANGES, to: 'PR', maxTries: 2 };

test('an approved PR passes the condition and the approve then fires passed; the other way round the read fires it (#1184)', () => {
  const read = readReviews(waiting(), approved()).state;
  assert.deepEqual([stageOf(read), passedOf(read)], ['PR', ['reviews']]);
  assert.equal(stageOf(approve(read).state), 'Done');
  assert.equal(stageOf(readReviews(approve(waiting()).state, approved()).state), 'Done');
});

test('changes requested fires changesRequested at once, the pending approval gone, one try counted (#1184)', () => {
  const { state } = readReviews(waiting(WITH_APPROVAL, [PASSED, { ...CHANGES, maxTries: 2 }]), asking());
  assert.deepEqual([stageOf(state), live(state)?.wait, live(state)?.approval], ['Build', undefined, undefined]);
  assert.deepEqual(live(state)?.tryLog?.map((r) => [r.n, r.cause]), [[1, 'changesRequested']]);
  assert.match(live(state)?.handover?.prompt ?? '', /Read the review/);
});

test('with no decision an approval and no request passes, a request beside an approval fires, no review stays pending (#1184)', () => {
  const bare = { url: APP, changes: [], approvals: 0 };
  assert.deepEqual(passedOf(readReviews(waiting(), { ...bare, approvals: 1 }).state), ['reviews']);
  assert.equal(stageOf(readReviews(waiting(), { ...bare, approvals: 1, changes: ['R1'] }).state), 'Build');
  assert.deepEqual(passedOf(readReviews(waiting(), bare).state), []);
});

test('two open PRs pass only when both are approved, and one asking for changes fires (#1184)', () => {
  const s = waiting(WITH_APPROVAL, [PASSED, CHANGES], APP, SITE);
  assert.deepEqual(passedOf(readReviews(s, approved(), pending(SITE)).state), []);
  assert.deepEqual(passedOf(readReviews(s, approved(), approved(SITE)).state), ['reviews']);
  assert.equal(stageOf(readReviews(s, approved(), asking(['R1'], SITE)).state), 'Build');
});

test('a PR of a repository in reviewsExcept, in any case, holds nothing and fires nothing; every open PR excepted passes (#1184)', () => {
  const s = waiting({ ...WITH_APPROVAL, reviewsExcept: ['Acme/Site'] }, [PASSED, CHANGES], APP, SITE);
  assert.deepEqual(passedOf(readReviews(s, approved(), asking(['R1'], SITE)).state), ['reviews']);
  assert.deepEqual(passedOf(readReviews(s, approved()).state), ['reviews'], 'its read may even have failed');
  assert.deepEqual(passedOf(readReviews(s, pending(), approved(SITE)).state), []);
  assert.deepEqual(passedOf(readReviews(withPrs(s, SITE), asking(['R1'], SITE)).state), ['reviews']);
});

test('with no open PR, one merged passes; no PR, or a closed one alone, stays pending (#1184)', () => {
  const s = waiting();
  assert.deepEqual(passedOf(readReviews(withPrs(s, { url: APP, state: 'merged' }, { url: SITE, state: 'closed' })).state), ['reviews']);
  assert.deepEqual(passedOf(readReviews(withPrs(s)).state), []);
  assert.deepEqual(passedOf(readReviews(withPrs(s, { url: APP, state: 'closed' })).state), []);
});

test('an MR asking for changes with no id holds the condition, fires nothing and takes a pass back (#1185)', () => {
  const s = waiting(WITH_APPROVAL, [PASSED, CHANGES], APP, MR);
  const passed = readReviews(s, approved(), approved(MR)).state;
  assert.deepEqual(passedOf(passed), ['reviews']);
  const held = readReviews(passed, approved(), asking([], MR)).state;
  assert.deepEqual([stageOf(held), passedOf(held), firedOn(held, MR)], ['PR', [], undefined]);
});

test('countedUrls leaves out the repositories of reviewsExcept, a GitLab full path in another case included (#1185)', () => {
  const nested = 'https://gitlab.com/acme/platform/app/-/merge_requests/7';
  assert.deepEqual(countedUrls({ reviewsExcept: ['Acme/Platform/App'] }, [APP, nested, MR]), [APP, MR]);
  assert.deepEqual(countedUrls({}, [APP, nested]), [APP, nested]);
});

test('a PR left out of the read changes nothing, pending or passed; the same answer again gives the same state (#1184)', () => {
  const s = waiting(WITH_APPROVAL, [PASSED, CHANGES], APP, SITE);
  assert.equal(live(readReviews(s, approved()).state), live(s));
  const read = readReviews(s, approved(), approved(SITE)).state;
  for (const prs of [[approved()], [approved(), approved(SITE)]]) {
    const again = readReviews(read, ...prs);
    assert.deepEqual([live(again.state) === live(read), again.effects], [true, []]);
  }
});

test('a dismissed approval takes the pass back even when the read left another PR out (#1184)', () => {
  const read = readReviews(waiting(WITH_APPROVAL, [PASSED, CHANGES], APP, SITE), approved(), approved(SITE)).state;
  const partial = readReviews(read, pending()).state;
  assert.deepEqual(passedOf(partial), []);
  assert.equal(stageOf(approve(partial).state), 'PR');
});

test('an approval dismissed after the pass takes it back, and the approve then fires nothing (#1184)', () => {
  const read = readReviews(waiting(), approved()).state;
  const dismissed = readReviews(read, pending()).state;
  assert.deepEqual(passedOf(dismissed), []);
  assert.equal(stageOf(approve(dismissed).state), 'PR');
});

test('a request fires once: back in the wait it holds the condition, a new review fires and counts, an approval passes (#1184)', () => {
  const first = readReviews(waiting(WITH_APPROVAL, [PASSED, LOOP]), asking(['R1'])).state;
  assert.deepEqual([stageOf(first), passedOf(first), firedOn(first)], ['PR', [], ['R1']]);
  const held = readReviews(first, asking(['R1']));
  assert.deepEqual([live(held.state) === live(first), held.effects], [true, []]);
  const second = readReviews(first, asking(['R2'])).state;
  assert.deepEqual([live(second)?.tryLog?.map((r) => r.n), firedOn(second)], [[1, 2], ['R2']]);
  assert.deepEqual(passedOf(readReviews(second, approved()).state), ['reviews']);
});

test('the request stays fired through Build and back, through a load of the state, and once the activity was deleted (#1184)', () => {
  const build = readReviews(waiting(), asking()).state;
  const back = reduce(reduce(build, { type: 'moveToStage', taskId: ID, stage: 'PR' }).state, POLL).state;
  assert.equal(live(back)?.wait?.stage, 'PR');
  assert.equal(stageOf(readReviews(back, asking()).state), 'PR');
  const loaded: State = { ...back, activityRecords: back.activityRecords.flatMap((r) => loadRecord(JSON.parse(JSON.stringify(r))) ?? []) };
  assert.deepEqual(firedOn(loaded), ['R1']);
  assert.equal(stageOf(readReviews(loaded, asking()).state), 'PR');
  const stopped = reduce(back, { type: 'stopWait', activityId: live(back)?.id ?? '' }).state;
  const marked = { ...stopped, activities: stopped.activities.map((a) => ({ ...a, worktree: '/wt', deleting: true as const })) }; // as the delete route leaves it
  const deleted = reduce(marked, { type: 'activityRemoved', activityId: live(back)?.id ?? '' }).state;
  const anew = reduce(deleted, { type: 'start', itemId: ID }).state;
  assert.ok(live(anew)?.wait && live(anew)?.id !== live(back)?.id, 'a new activity waits');
  const reported = withPrs(anew, APP); // the new activity's record holds the link too, with nothing fired on it
  assert.equal(stageOf(readReviews(reported, asking()).state), 'PR');
});

test('requests on two PRs in one read fire once and neither fires again (#1184)', () => {
  const s = waiting(WITH_APPROVAL, [PASSED, LOOP], APP, SITE);
  const fired = readReviews(s, asking(['R1', 'R2']), asking(['R3'], SITE)).state;
  assert.deepEqual([live(fired)?.tryLog?.length, firedOn(fired), firedOn(fired, SITE)], [1, ['R1', 'R2'], ['R3']]);
  assert.equal(live(readReviews(fired, asking(['R1', 'R2']), asking(['R3'], SITE)).state), live(fired));
});

test('with no transition the task stops naming the outcome, and a manual start waits for the reviewer; out of tries it stops too (#1184)', () => {
  const { state } = readReviews(waiting(WITH_APPROVAL, [PASSED]), asking());
  assert.deepEqual([stageOf(state), live(state)?.stopped, live(state)?.error, live(state)?.wait], ['PR', true, `${NO_TRANSITION}changesRequested`, undefined]);
  const started = reduce(state, { type: 'start', itemId: ID }).state;
  const held = readReviews(started, asking()).state;
  assert.deepEqual([live(held)?.error, live(held)?.wait?.passed], [undefined, []]);
  const once = readReviews(waiting(WITH_APPROVAL, [PASSED, { ...LOOP, maxTries: 1 }]), asking(['R1'])).state;
  const out = readReviews(once, asking(['R2'])).state;
  assert.deepEqual([live(out)?.error, firedOn(out)], [`${TRIES_OUT}changesRequested · 1`, ['R2']]);
});

test('a wait that checks no reviews, no wait at all, a task its source is closing and a Quit ignore the read (#1184)', () => {
  const s = waiting();
  const leaving = { ...s, tasks: s.tasks.map((t) => ({ ...t, leaving: true as const })) };
  const stopped = reduce(s, { type: 'stopWait', activityId: live(s)?.id ?? '' }).state;
  for (const state of [waiting({ conditions: ['approval'] }), stopped, leaving, { ...s, cleanStop: true as const }]) {
    const read = readReviews(state, asking());
    assert.deepEqual([stageOf(read.state), live(read.state)?.wait, firedOn(read.state), read.effects], ['PR', live(state)?.wait, undefined, []]);
  }
});

test('a read never writes to its input (#1184)', () => {
  const s = deepFreeze(waiting(ONLY_REVIEWS));
  assert.equal(stageOf(readReviews(s, asking()).state), 'Build');
  assert.equal(stageOf(readReviews(s, approved()).state), 'Done');
  assert.equal(firedOn(s), undefined);
});

test('the move is the stage\'s own in the event log, and hive.log names the PRs by number only (#1184)', () => {
  const s = waiting();
  const event: HiveEvent = { type: 'reviewsRead', activityId: live(s)?.id ?? '', prs: [asking()] };
  const moved = deriveFacts(s, reduce(s, event).state, event, Date.now()).flatMap((r) => (r.event === 'task.moved' ? [[r.to, r.by]] : []));
  assert.deepEqual(moved, [['Build', 'on_finish']]);
  assert.equal(describeEvent({ ...event, activityId: 'abcdef123456' }), 'reviewsRead activity=abcdef12 prs=#7');
  assert.equal(describeEvent({ type: 'reviewsRead', activityId: 'abcdef123456', prs: [] }), 'reviewsRead activity=abcdef12 prs=-');
});
