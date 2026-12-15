import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordsOf, withRecord } from '../src/activities.js';
import { reduce } from '../src/orchestrator.js';
import { createCiReader } from '../src/server-ci.js';
import type { HiveEvent, Stage, State, Transition } from '../src/types.js';
import { approve, listed, live, PASSED, polled } from './fixtures/stage-wait.js';
import { APP, CHANGES, ONLY_REVIEWS, SITE, waiting } from './fixtures/stage-wait-reviews.js';

// The wait's reader over reviews (#1184): one query for the CI and the reviews, and the order their events reach the reducer in.

const CI_AND_REVIEWS: Partial<Stage> = { conditions: ['ci', 'reviews'], ciChecks: 'all', rerunOnce: false };
const CI_FAILS: Transition = { from: 'PR', to: 'Build', when: 'ciFailed' };
const MR = 'https://gitlab.com/acme/app/-/merge_requests/4';

// GitHub's answer for one PR: its one check's conclusion (null: still running) and its one review
const answer = (conclusion: string | null, decision: string, review: string): unknown => ({
  baseRef: null, reviewDecision: decision, latestOpinionatedReviews: { nodes: [{ id: 'R1', state: review }] },
  headCommit: { nodes: [{ commit: { oid: 'h1', statusCheckRollup: { state: 'PENDING', contexts: { nodes: [
    { __typename: 'CheckRun', name: 'build', status: conclusion === null ? 'IN_PROGRESS' : 'COMPLETED', conclusion, detailsUrl: 'https://github.com/acme/app/actions/runs/11/job/1', checkSuite: { workflowRun: { databaseId: 11 } } },
  ] } } } }] },
});
const APPROVED = ['APPROVED', 'APPROVED'] as const;
const ASKED = ['CHANGES_REQUESTED', 'CHANGES_REQUESTED'] as const;
const DISMISSED = ['REVIEW_REQUIRED', 'DISMISSED'] as const;

// The reader over a live state: every event it dispatches goes through reduce, as the server's dispatch does; `slow` runs while the first dispatch
// is still awaited, as a next stage's worktree setup holds it
function harness(start: State, gql: (query: string) => unknown, slow?: () => Promise<void>) {
  const h = { state: start, queries: [] as string[], events: [] as HiveEvent[] };
  const reader = createCiReader({
    gql: async (query) => { h.queries.push(query); return gql(query); },
    exec: async () => ({ stdout: '' }),
    dispatch: async (event) => {
      h.events.push(event);
      const { state, effects } = reduce(h.state, event);
      h.state = state;
      if (h.events.length === 1) await slow?.();
      return effects;
    },
    log: { error: () => undefined }, state: () => h.state,
  });
  return { h, reader };
}
const typesOf = (events: HiveEvent[]): string[] => events.map((e) => e.type);
const stageOf = (s: State): string | undefined => s.tasks[0]?.stage;
// A wait whose ci and reviews are latched as given, as earlier reads left it
const latched = (s: State, passed: readonly ('ci' | 'reviews')[]): State => ({ ...s, activities: s.activities.map((a) => (a.wait === undefined ? a : { ...a, wait: { ...a.wait, passed: [...passed] } })) });

test('a wait checking only reviews asks for a read as it starts; one checking the approval alone does not (#1184)', () => {
  const { state, effects } = polled([PASSED], ONLY_REVIEWS);
  assert.deepEqual(effects.filter((e) => e.type === 'ciRead'), [{ type: 'ciRead', activityId: live(state)?.id }]);
  assert.equal(live(state)?.ci, undefined);
  assert.equal(polled([PASSED], CI_AND_REVIEWS).effects.filter((e) => e.type === 'ciRead').length, 1, 'one read for both');
  assert.equal(polled().effects.some((e) => e.type === 'ciRead'), false);
});

test('a wait checking only reviews is read by the timer and by its start, with no CI event (#1184)', async () => {
  const { h, reader } = harness(waiting(), () => ({ p0: answer('FAILURE', ...APPROVED) }));
  await reader.readAll();
  await reader.readOne(live(h.state)?.id ?? '');
  assert.deepEqual([h.queries.length, typesOf(h.events), live(h.state)?.wait?.passed], [2, ['reviewsRead', 'reviewsRead'], ['reviews']]);
  assert.equal(stageOf(approve(h.state).state), 'Done');
});

test('one query reads the reviews and the CI of every wait, and a wait that checks no reviews gets no reviewsRead (#1184)', async () => {
  const both = harness(waiting(CI_AND_REVIEWS, [PASSED], APP, SITE), () => ({ p0: answer('SUCCESS', ...APPROVED), p1: answer(null, ...APPROVED) }));
  await both.reader.readAll();
  assert.deepEqual([both.h.queries.length, typesOf(both.h.events), live(both.h.state)?.wait?.passed], [1, ['ciRead', 'reviewsRead'], ['reviews']]);
  const ci = harness(waiting({ ...CI_AND_REVIEWS, conditions: ['approval', 'ci'] }), () => ({ p0: answer('SUCCESS', ...APPROVED) }));
  await ci.reader.readAll();
  assert.deepEqual(typesOf(ci.h.events), ['ciRead']);
  const approval = harness(waiting({ conditions: ['approval'] }), () => ({}));
  await approval.reader.readAll();
  assert.deepEqual([approval.h.queries, approval.h.events], [[], []]);
});

test('passed never fires on what the same read contradicts: an approval dismissed as CI passes, a check running as the review approves (#1184)', async () => {
  const dismissed = harness(latched(waiting(CI_AND_REVIEWS), ['reviews']), () => ({ p0: answer('SUCCESS', ...DISMISSED) }));
  await dismissed.reader.readAll();
  assert.deepEqual([stageOf(dismissed.h.state), live(dismissed.h.state)?.wait?.passed], ['PR', ['ci']]);
  const running = harness(latched(waiting(CI_AND_REVIEWS), ['ci']), () => ({ p0: answer(null, ...APPROVED) }));
  await running.reader.readAll();
  assert.deepEqual([stageOf(running.h.state), live(running.h.state)?.wait?.passed], ['PR', ['reviews']]);
  const green = harness(waiting(CI_AND_REVIEWS), () => ({ p0: answer('SUCCESS', ...APPROVED) }));
  await green.reader.readAll();
  assert.equal(stageOf(green.h.state), 'Done', 'both in one read');
});

test('a CI failure and a request for changes in one read fire changesRequested alone; late logs change nothing (#1184)', async () => {
  const s = waiting(CI_AND_REVIEWS, [PASSED, { ...CHANGES, maxTries: 2 }, { ...CI_FAILS, maxTries: 2 }]);
  const { h, reader } = harness(s, () => ({ p0: answer('FAILURE', ...ASKED) }));
  await reader.readAll();
  assert.deepEqual([stageOf(h.state), live(h.state)?.tryLog?.map((r) => r.cause)], ['Build', ['changesRequested']]);
  const late = reduce(h.state, { type: 'ciFailed', activityId: live(h.state)?.id ?? '', names: ['build'], output: 'x' }).state;
  assert.equal(live(late), live(h.state));
});

test('a query that fails leaves the reviews as they were, and a PR missing from the answer is left out of the read (#1184)', async () => {
  const failing = harness(latched(waiting(), ['reviews']), () => { throw new Error('HTTP 502'); });
  await failing.reader.readAll();
  assert.deepEqual([failing.h.events, live(failing.h.state)?.wait?.passed], [[], ['reviews']]);
  const partial = harness(waiting(ONLY_REVIEWS, [PASSED], APP, SITE), () => ({ p0: answer('SUCCESS', ...APPROVED), p1: null }));
  await partial.reader.readAll();
  assert.deepEqual([partial.h.events.map((e) => (e.type === 'reviewsRead' ? e.prs.map((p) => p.url) : e.type)), stageOf(partial.h.state)], [[[APP]], 'PR']);
});

test('a GitLab MR never reaches GitHub and reads unread, which holds the condition (#1184)', async () => {
  const { h, reader } = harness(waiting(ONLY_REVIEWS, [PASSED], MR), () => ({}));
  await reader.readAll();
  assert.deepEqual([h.queries, h.events.map((e) => (e.type === 'reviewsRead' ? e.prs : e.type)), stageOf(h.state)], [[], [[{ url: MR, changes: [], approvals: 0, unread: true }]], 'PR']);
});

// Two tasks waiting in the same stage: the first with APP open, the second with SITE
const SECOND = 'board:item2';
function twoWaiting(wait: Partial<Stage>): State {
  const s = reduce(waiting(wait), { type: 'poll', source: 'board', items: [listed('PR'), listed('PR', { itemId: SECOND, id: '2' })] }).state;
  const record = recordsOf(s, SECOND).at(-1);
  assert.ok(record, 'the second task waits too');
  return withRecord(s, { ...record, prs: [{ url: SITE, state: 'open' }] });
}
const secondOf = (s: State): string | undefined => s.tasks.find((t) => t.item.itemId === SECOND)?.stage;

test('one query reads two waits, each given its own PRs alone (#1184)', async () => {
  const { h, reader } = harness(twoWaiting(CI_AND_REVIEWS), () => ({ p0: answer('SUCCESS', ...APPROVED), p1: answer(null, ...APPROVED) }));
  await reader.readAll();
  const read = h.events.map((e) => (e.type === 'ciRead' || e.type === 'reviewsRead' ? [e.type, e.prs.map((p) => p.url)] : e.type));
  assert.deepEqual([h.queries.length, read], [1, [['ciRead', [APP]], ['reviewsRead', [APP]], ['ciRead', [SITE]], ['reviewsRead', [SITE]]]]);
  assert.deepEqual([stageOf(h.state), secondOf(h.state)], ['Done', 'PR']);
});

test('a read held back behind another task\'s slow dispatch never lands over a newer one: an approval dismissed meanwhile stays gone (#1184)', async () => {
  let isDismissed = false;
  // SITE is p1 beside APP, and p0 once the first task left
  const gql = (query: string): unknown => {
    const site = isDismissed ? answer('SUCCESS', ...DISMISSED) : answer('SUCCESS', ...APPROVED);
    return query.includes(APP) ? { p0: answer('SUCCESS', ...APPROVED), p1: site } : { p0: site };
  };
  const { h, reader } = harness(twoWaiting(ONLY_REVIEWS), gql, async () => { isDismissed = true; await reader.readAll(); });
  await reader.readAll();
  assert.deepEqual([h.queries.length, stageOf(h.state), secondOf(h.state)], [2, 'Done', 'PR']);
});
