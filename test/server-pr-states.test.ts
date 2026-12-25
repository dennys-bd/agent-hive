import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prsOf } from '../src/activities.js';
import { type GitlabAnswer, GitlabHttpError } from '../src/gitlab/api.js';
import type { GitlabReadAccess } from '../src/gitlab/pr-states.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { GithubClient } from '../src/github-on.js';
import type { PrActivity } from '../src/pull-requests.js';
import { pollPrStates } from '../src/server-pr-states.js';
import type { Gql, HiveEvent, State, Task } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { withWork } from './fixtures/work.js';

// The PR poll split by host (#1052), over the real reducer: what each task's record holds after it
const GH = 'https://github.com/acme/app/pull/9';
const MERGED = 'https://git.example.com/acme/app/-/merge_requests/3';
const CLOSED = 'https://gitlab.com/acme/site/-/merge_requests/4';
const OPENED = '2026-11-20T10:00:00.000Z';
const task = (n: number): Task => ({ item: { itemId: `local:${n}`, id: String(n), title: `Task ${n}`, body: '', url: '' }, stage: 'review', boardColumn: '', auto: true });

// Task 1 holds the GitHub PR, task 2 both MRs, every one open
function opened(): State {
  const one = withWork({ ...initialState(1), tasks: [task(1), task(2)] }, 'local:1', {}, { prs: [{ url: GH, state: 'open' }] });
  return withWork(one, 'local:2', {}, { prs: [{ url: MERGED, state: 'open' }, { url: CLOSED, state: 'open' }] });
}

// Both GitLab hosts' answers by API path; a path in `failing` (or under it) is a 503, any other unknown one a 404
const PATHS: Record<string, GitlabAnswer> = {
  'projects/acme%2Fapp/merge_requests/3': { body: { state: 'merged', created_at: OPENED, merged_at: '2026-11-21T09:00:00.000Z' } },
  'projects/acme%2Fapp/merge_requests/3/commits?per_page=100': { body: [{ id: 'abcdef0123456789', committed_date: '2026-11-20T11:00:00.000Z' }] },
  'projects/acme%2Fsite/merge_requests/4': { body: { state: 'closed', created_at: OPENED, closed_at: '2026-11-21T10:00:00.000Z' } },
  'projects/acme%2Fsite/merge_requests/4/commits?per_page=100': { body: [] },
};
const answering = (failing: readonly string[] = []): GitlabReadAccess => async () => ({
  get: async (path: string) => {
    if (failing.some((prefix) => path.startsWith(prefix))) throw new GitlabHttpError(503);
    if (!Object.hasOwn(PATHS, path)) throw new GitlabHttpError(404);
    return PATHS[path];
  },
});
const GH_MERGED = () => ({ p0: { state: 'MERGED', mergedAt: '2026-11-22T08:00:00.000Z' } });

interface Harness { state: State; events: HiveEvent[]; queries: string[]; lines: string[]; activity: { github: string[]; gitlab: PrActivity[]; open: readonly string[] }[] }

const clientFor = (gql: Gql): GithubClient => ({ gql, gqlJson: async () => assert.fail('a poll writes nothing'), gh: async () => assert.fail('a poll reads GraphQL only') });

function harness(
  gitlab: GitlabReadAccess, gql: (query: string) => unknown = GH_MERGED, state: State = opened(), distro?: { holds(url: string): boolean; gql(query: string): unknown },
): { h: Harness; run: () => Promise<void> } {
  const h: Harness = { state, events: [], queries: [], lines: [], activity: [] };
  const recorded = (answer: (query: string) => unknown): Gql => async (query) => { h.queries.push(query); return answer(query); };
  const local = clientFor(recorded(gql));
  const other = distro && clientFor(recorded(distro.gql));
  const run = (): Promise<void> => pollPrStates({
    state: () => h.state,
    github: (url) => (other !== undefined && distro?.holds(url) ? other : local),
    gitlab,
    dispatch: async (event) => { h.events.push(event); h.state = reduce(h.state, event).state; return []; },
    log: { error: (line: string) => { h.lines.push(line); } },
    pollPrActivity: async (_state, github, _gql, mrs = [], open = github) => { h.activity.push({ github, gitlab: mrs, open }); },
  });
  return { h, run };
}

test('a GitHub PR and two MRs open: the GitHub query holds no GitLab link, the MRs read merged and closed with their times, each host dispatches its own prStates, and the activity gets both (#1052)', async () => {
  const { h, run } = harness(answering());
  await run();
  assert.equal(h.queries.length, 1);
  assert.ok(h.queries[0].includes(GH) && !h.queries[0].includes('merge_requests'), h.queries[0]);
  assert.deepEqual(prsOf(h.state, 'local:2'), [
    { url: MERGED, state: 'merged', openedAt: OPENED, mergedAt: '2026-11-21T09:00:00.000Z' },
    { url: CLOSED, state: 'closed', openedAt: OPENED, closedAt: '2026-11-21T10:00:00.000Z' },
  ]);
  assert.deepEqual(prsOf(h.state, 'local:1'), [{ url: GH, state: 'merged', mergedAt: '2026-11-22T08:00:00.000Z' }]);
  assert.equal(h.events.filter((e) => e.type === 'prStates').length, 2);
  assert.deepEqual(h.activity, [{
    github: [GH], open: [GH, MERGED, CLOSED],
    gitlab: [
      { url: MERGED, commits: 1, afterOpen: 1, recent: [{ sha: 'abcdef01', committedAt: '2026-11-20T11:00:00.000Z' }], checks: [] },
      { url: CLOSED, commits: 0, afterOpen: 0, recent: [], checks: [] },
    ],
  }]);
  assert.deepEqual(h.lines, []);
});

test('a failing MR read is logged with its host and number, that MR stays open, and the GitHub PR and the other MR still update (#1052)', async () => {
  const { h, run } = harness(answering(['projects/acme%2Fapp/merge_requests/3']));
  await run();
  assert.deepEqual(prsOf(h.state, 'local:2').map((pr) => pr.state), ['open', 'closed']);
  assert.equal(prsOf(h.state, 'local:1')[0]?.state, 'merged');
  assert.deepEqual(h.lines, ['pr states gitlab git.example.com #3: gitlab api: HTTP 503']);
});

test('a failing commits read costs no state: the MR reads merged and the failure is its own line (#1052)', async () => {
  const { h, run } = harness(answering(['projects/acme%2Fapp/merge_requests/3/commits']));
  await run();
  assert.equal(prsOf(h.state, 'local:2')[0]?.state, 'merged');
  assert.deepEqual(h.lines, ['pr activity gitlab git.example.com #3: gitlab api: HTTP 503']);
});

test('a host with no account is logged once per poll and its MR keeps its state; the first poll after a connect reads it, with no restart (#1052)', async () => {
  let isConnected = false;
  const access: GitlabReadAccess = async (host) => (isConnected || host !== 'git.example.com' ? answering()(host) : undefined);
  const { h, run } = harness(access);
  await run();
  assert.deepEqual(h.lines, ['pr states gitlab git.example.com: no account']);
  assert.equal(prsOf(h.state, 'local:2')[0]?.state, 'open');
  isConnected = true;
  await run();
  assert.equal(prsOf(h.state, 'local:2')[0]?.state, 'merged');
  assert.equal(h.lines.length, 1);
});

test('the GitHub query failing costs no MR its state; with only MRs open no GitHub query is sent (#1052)', async () => {
  const failing = harness(answering(), () => { throw new Error('gh api graphql: HTTP 502'); });
  await failing.run();
  assert.deepEqual(failing.h.lines, ['pr states: gh api graphql: HTTP 502']);
  assert.deepEqual(prsOf(failing.h.state, 'local:2').map((pr) => pr.state), ['merged', 'closed']);
  assert.equal(prsOf(failing.h.state, 'local:1')[0]?.state, 'open');
  const mrOnly = withWork({ ...initialState(1), tasks: [task(2)] }, 'local:2', {}, { prs: [{ url: MERGED, state: 'open' }] });
  const only = harness(answering(), GH_MERGED, mrOnly);
  await only.run();
  assert.deepEqual(only.h.queries, []);
  assert.equal(prsOf(only.h.state, 'local:2')[0]?.state, 'merged');
});

// Task 1 waits on merge in review, holding these PRs; task 2 has a closed one and waits on nothing
function awaitingMerge(...urls: string[]): State {
  const stages = flowed([{ name: 'review', from: {}, action: 'wait', conditions: ['merge'] }, { name: 'done', from: {} }], [{ from: 'review', to: 'done', when: 'passed' }]);
  const wait = { stage: 'review', since: OPENED, passed: [] };
  const one = withWork({ ...initialState(1), signal: 'red', ...stages, tasks: [task(1), task(2)] }, 'local:1', { wait }, { prs: urls.map((url) => ({ url, state: 'closed' as const })) });
  return withWork(one, 'local:2', { stopped: true }, { prs: [{ url: 'https://github.com/acme/app/pull/10', state: 'closed' }] });
}
const stageOfOne = (state: State): string | undefined => state.tasks.find((t) => t.item.itemId === 'local:1')?.stage;

test('a closed GitHub PR is asked about only while its task waits on a merge, and one reopened and merged there settles the wait (#1182)', async () => {
  const answers = [{ p0: { state: 'OPEN' } }, { p0: { state: 'MERGED' } }];
  const { h, run } = harness(answering(), () => answers.shift(), awaitingMerge(GH));
  await run();
  assert.ok(h.queries[0].includes(GH) && !h.queries[0].includes('/pull/10'), h.queries[0]);
  assert.deepEqual([prsOf(h.state, 'local:1')[0]?.state, stageOfOne(h.state)], ['open', 'review']);
  assert.deepEqual(h.activity, [{ github: [], gitlab: [], open: [] }], 'a PR read while closed brings nothing to the fact log');
  await run();
  assert.equal(stageOfOne(h.state), 'done');
});

test('a closed GitHub PR that fails to read costs the open ones nothing: each kind has its own query (#1182)', async () => {
  const open = 'https://github.com/acme/app/pull/11';
  const state = withWork(awaitingMerge(GH), 'local:2', {}, { prs: [{ url: open, state: 'open' }] });
  const { h, run } = harness(answering(), (query) => { if (query.includes(GH)) throw new Error('gh api graphql: FORBIDDEN'); return GH_MERGED(); }, state);
  await run();
  assert.deepEqual([prsOf(h.state, 'local:2')[0]?.state, stageOfOne(h.state), h.lines], ['merged', 'review', ['pr states: gh api graphql: FORBIDDEN']]);
});

test('a closed MR of a task waiting on a merge is read for its state alone, no commits, and settles the wait once merged (#1182)', async () => {
  const { h, run } = harness(answering(['projects/acme%2Fapp/merge_requests/3/commits']), GH_MERGED, awaitingMerge(MERGED));
  await run();
  assert.deepEqual([h.queries, h.lines, stageOfOne(h.state)], [[], [], 'done']);
  assert.deepEqual(h.activity, [{ github: [], gitlab: [], open: [] }]);
});

const ON_X = 'https://github.com/acme/linux/pull/5';
const twoMachines = (): State => withWork({ ...initialState(1), tasks: [task(1), task(2)] }, 'local:1', {}, { prs: [{ url: GH, state: 'open' }, { url: ON_X, state: 'open' }] });
const holdsOnX = (url: string): boolean => url === ON_X;

test('PRs on two machines are two queries, each with its own links, and both states land (#1329)', async () => {
  const { h, run } = harness(answering(), GH_MERGED, twoMachines(), { holds: holdsOnX, gql: () => ({ p0: { state: 'CLOSED' } }) });
  await run();
  assert.equal(h.queries.length, 2);
  assert.ok(h.queries.every((query) => query.includes(GH) !== query.includes(ON_X)));
  assert.deepEqual(prsOf(h.state, 'local:1').map((pr) => pr.state), ['merged', 'closed']);
});

test('a distro that fails its query leaves its own PRs as they were and the host\'s are read (#1329)', async () => {
  const { h, run } = harness(answering(), GH_MERGED, twoMachines(), { holds: holdsOnX, gql: () => { throw new Error('machine wsl:X is unavailable: closed'); } });
  await run();
  assert.deepEqual(prsOf(h.state, 'local:1').map((pr) => pr.state), ['merged', 'open']);
  assert.deepEqual(h.lines, ['pr states: machine wsl:X is unavailable: closed']);
});

test('several PRs on one machine stay one query (#1329)', async () => {
  const { h, run } = harness(answering(), GH_MERGED, twoMachines());
  await run();
  assert.equal(h.queries.length, 1);
  assert.ok(h.queries[0].includes(GH) && h.queries[0].includes(ON_X));
});
