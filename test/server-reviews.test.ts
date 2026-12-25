import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordsOf, withRecord } from '../src/activities.js';
import type { GitlabGraphqlAccess } from '../src/gitlab/pr-reviews.js';
import { reduce } from '../src/orchestrator.js';
import { createCiReader } from '../src/server-ci.js';
import type { Effect, HiveEvent, Stage, State, Transition } from '../src/types.js';
import { fakeGitlabApi } from './fake-gitlab.js';
import { fakeMachine } from './fake-machine.js';
import { job, mrCi, pipeline } from './fixtures/gitlab-ci.js';
import { approve, listed, live, PASSED, polled } from './fixtures/stage-wait.js';
import { APP, CHANGES, ONLY_REVIEWS, SITE, waiting, WITH_APPROVAL } from './fixtures/stage-wait-reviews.js';

// The wait's reader over reviews (#1184): one query for the CI and the reviews, the order their events reach the reducer in, and GitLab's MRs
// beside GitHub's PRs (#1185).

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
function harness(start: State, gql: (query: string) => unknown, slow?: () => Promise<void>, gitlab: GitlabGraphqlAccess = async () => undefined) {
  const h = { state: start, queries: [] as string[], events: [] as HiveEvent[], effects: [] as Effect[], errors: [] as string[] };
  const client = { gql: async (query: string) => { h.queries.push(query); return gql(query); }, gqlJson: async () => ({}), gh: async () => '' };
  const machine = fakeMachine({ exec: async () => ({ stdout: '' }) });
  const reader = createCiReader({
    github: () => client,
    gitlab: async (host) => {
      const api = await gitlab(host);
      return api === undefined ? undefined : { ...fakeGitlabApi({}).api, ...api };
    },
    machineFor: () => machine,
    dispatch: async (event) => {
      h.events.push(event);
      const { state, effects } = reduce(h.state, event);
      h.state = state;
      h.effects.push(...effects);
      if (h.events.length === 1) await slow?.();
      return effects;
    },
    log: { error: (message) => { h.errors.push(message); } }, state: () => h.state,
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
  assert.deepEqual([failing.h.events.map((e) => (e.type === 'reviewsRead' ? e.prs : e.type)), live(failing.h.state)?.wait?.passed], [[[]], ['reviews']]);
  const partial = harness(waiting(ONLY_REVIEWS, [PASSED], APP, SITE), () => ({ p0: answer('SUCCESS', ...APPROVED), p1: null }));
  await partial.reader.readAll();
  assert.deepEqual([partial.h.events.map((e) => (e.type === 'reviewsRead' ? e.prs.map((p) => p.url) : e.type)), stageOf(partial.h.state)], [[[APP]], 'PR']);
});

// GitLab's answer for one MR: approved by someone, or one reviewer asking for changes in the note `id`
const mrAnswer = (approved: boolean, id?: string): unknown => ({ data: { project: { mergeRequest: {
  approved, approvedBy: { nodes: approved ? [{ username: 'ana' }] : [] },
  reviewers: { nodes: id === undefined ? [] : [{ username: 'bia', mergeRequestInteraction: { reviewState: 'REQUESTED_CHANGES' } }] },
  notes: { nodes: id === undefined ? [] : [{ id, system: true, body: 'requested changes', createdAt: '2026-12-01T10:00:00Z', author: { username: 'bia' } }] },
} } } });
// Every GitLab host with an account, each query answered by `body`; asked: the MRs queried
function gitlabOf(body: () => unknown): { gitlab: GitlabGraphqlAccess; asked: string[] } {
  const asked: string[] = [];
  return { asked, gitlab: async () => ({ graphql: async (_query, { fullPath, iid }) => { asked.push(`${String(fullPath)}!${String(iid)}`); return { body: body() }; } }) };
}
const passedOf = (s: State): string[] | undefined => live(s)?.wait?.passed;
const readsOf = (events: HiveEvent[]): unknown[] => events.map((e) => (e.type === 'reviewsRead' ? e.prs.map((p) => [p.url, p.decision]) : e.type));
const unavailable = (): never => { throw new Error('HTTP 502'); };

test('an approved GitLab MR passes the condition, and GitHub gets no query (#1185)', async () => {
  const { gitlab, asked } = gitlabOf(() => mrAnswer(true));
  const { h, reader } = harness(waiting(ONLY_REVIEWS, [PASSED], MR), () => ({}), undefined, gitlab);
  await reader.readAll();
  assert.deepEqual([h.queries, asked, readsOf(h.events), stageOf(h.state)], [[], ['acme/app!4'], [[[MR, 'approved']]], 'Done']);
});

test('a request on an MR fires changesRequested once; the same note never again, a new one does (#1185)', async () => {
  let id = 'N1';
  const { gitlab } = gitlabOf(() => mrAnswer(false, id));
  const { h, reader } = harness(waiting(WITH_APPROVAL, [PASSED, { ...CHANGES, to: 'PR', maxTries: 3 }], MR), () => ({}), undefined, gitlab);
  const tries = (): (string | undefined)[] | undefined => live(h.state)?.tryLog?.map((r) => r.cause);
  await reader.readAll();
  await reader.readAll();
  assert.deepEqual([tries(), passedOf(h.state)], [['changesRequested'], []]);
  id = 'N2';
  await reader.readAll();
  assert.deepEqual(tries(), ['changesRequested', 'changesRequested']);
});

test('a PR and an MR arrive in one read and pass only when both are approved (#1185)', async () => {
  let isApproved = false;
  const { gitlab } = gitlabOf(() => mrAnswer(isApproved));
  const { h, reader } = harness(waiting(WITH_APPROVAL, [PASSED], APP, MR), () => ({ p0: answer('SUCCESS', ...APPROVED) }), undefined, gitlab);
  await reader.readAll();
  assert.deepEqual([readsOf(h.events), passedOf(h.state)], [[[[APP, 'approved'], [MR, 'pending']]], []]);
  isApproved = true;
  await reader.readAll();
  assert.deepEqual(passedOf(h.state), ['reviews']);
});

test('GitLab failing beside an approved PR gives no pass and takes none back, and is logged (#1185)', async () => {
  const cases: [GitlabGraphqlAccess, string][] = [
    [gitlabOf(unavailable).gitlab, 'reviews read gitlab gitlab.com #4: HTTP 502'],
    [async () => undefined, 'reviews read gitlab gitlab.com: no account'],
    [async () => unavailable(), 'reviews read gitlab: HTTP 502'],
  ];
  for (const [gitlab, line] of cases) {
    for (const before of [[], ['reviews' as const]]) {
      const { h, reader } = harness(latched(waiting(WITH_APPROVAL, [PASSED], APP, MR), before), () => ({ p0: answer('SUCCESS', ...APPROVED) }), undefined, gitlab);
      await reader.readAll();
      assert.deepEqual([passedOf(h.state), h.errors], [before, [line]]);
    }
  }
});

test('GitHub failing beside an MR asking for changes still fires (#1185)', async () => {
  const { h, reader } = harness(waiting(WITH_APPROVAL, [PASSED, CHANGES], APP, MR), unavailable, undefined, gitlabOf(() => mrAnswer(false, 'N1')).gitlab);
  await reader.readAll();
  assert.equal(stageOf(h.state), 'Build');
});

test('an MR in reviewsExcept is never asked for and passes with no account, even while GitHub fails (#1185)', async () => {
  const { gitlab, asked } = gitlabOf(() => mrAnswer(false));
  const excepted = harness(waiting({ ...WITH_APPROVAL, reviewsExcept: ['Acme/App'] }, [PASSED], MR), () => ({}), undefined, gitlab);
  await excepted.reader.readAll();
  assert.deepEqual([asked, passedOf(excepted.h.state)], [[], ['reviews']]);
  const both = harness(waiting({ ...WITH_APPROVAL, reviewsExcept: ['acme/app'] }, [PASSED], APP, MR), unavailable);
  await both.reader.readAll();
  assert.deepEqual([passedOf(both.h.state), both.h.errors], [['reviews'], ['ci read: HTTP 502']], 'no account, and nothing said of it');
});

test('a wait checking only the reviews asks no CI of its MR, and one checking only ci no reviews (#790)', async () => {
  for (const [conditions, field] of [[['reviews'], 'approved'], [['ci'], 'headPipeline']] as const) {
    const queries: string[] = [];
    const gitlab: GitlabGraphqlAccess = async () => ({ graphql: async (query) => { queries.push(query); return { body: {} }; } });
    const { reader } = harness(waiting({ ...CI_AND_REVIEWS, conditions: [...conditions] }, [PASSED], MR), () => ({}), undefined, gitlab);
    await reader.readAll();
    assert.deepEqual([queries.length, queries.every((query) => query.includes(field))], [1, true], field);
  }
});

test('an MR\'s failed pipeline is retried once for its head; failing again ends the wait in ciFailed with the job\'s name, link and log (#790)', async () => {
  let finishedAt = '2026-10-01T10:00:00Z';
  const { api, calls } = fakeGitlabApi({
    'POST graphql': () => mrCi(pipeline([job(1, 'build', 'FAILED', { finishedAt })])),
    'POST projects/acme%2Fapp/pipelines/900/retry': {}, 'TEXT projects/acme%2Fapp/jobs/1/trace': 'boom\n',
  });
  const { h, reader } = harness(waiting({ conditions: ['ci'], ciChecks: 'required', rerunOnce: true }, [PASSED, CI_FAILS], MR), () => ({}), undefined, async () => api);
  await reader.readAll();
  const rerun = h.effects.find((e) => e.type === 'ciRerun');
  assert.ok(rerun?.type === 'ciRerun');
  await reader.rerun(rerun);
  await reader.readAll();
  assert.equal(h.effects.some((e) => e.type === 'ciCollect'), false, 'the old failure is not the retry\'s');
  finishedAt = '2099-01-01T00:00:00Z';
  await reader.readAll();
  const collect = h.effects.find((e) => e.type === 'ciCollect');
  assert.ok(collect?.type === 'ciCollect');
  await reader.collect(collect);
  assert.equal(calls.filter((call) => call.path.endsWith('/retry')).length, 1);
  const failed = h.events.at(-1);
  assert.ok(failed?.type === 'ciFailed');
  assert.deepEqual([failed.names, failed.output, stageOf(h.state)], [['build'], 'build · #4 · https://gitlab.com/acme/app/-/jobs/1\nboom', 'Build']);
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

test('two tasks waiting on one MR ask for it once (#1185)', async () => {
  const { gitlab, asked } = gitlabOf(() => mrAnswer(true));
  const s = twoWaiting(ONLY_REVIEWS);
  const onMr: State = { ...s, activityRecords: s.activityRecords.map((r) => (r.prs === undefined ? r : { ...r, prs: [{ url: MR, state: 'open' as const }] })) };
  const { h, reader } = harness(onMr, () => ({}), undefined, gitlab);
  await reader.readAll();
  assert.deepEqual([asked, stageOf(h.state), secondOf(h.state)], [['acme/app!4'], 'Done', 'Done']);
});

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
