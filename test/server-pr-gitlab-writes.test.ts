import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { GitlabHttpError } from '../src/gitlab/api.js';
import { initialState } from '../src/orchestrator.js';
import type { RefetchOutcome } from '../src/read-model/loop.js';
import type { PrRouteDeps } from '../src/server-pr.js';
import { registerPrGithubRoutes } from '../src/server-pr-github.js';
import { type CombConfig, type Exec, PR_BODY_MAX, type PrDraft, type PrReviewFile, type Workspace } from '../src/types.js';
import { fakeGitlabApi, type GitlabCall } from './fake-gitlab.js';
import { fakeMachine } from './fake-machine.js';
import { bridge, commitStatus, job, mrCi, pipeline } from './fixtures/gitlab-ci.js';

// acme/platform/app on gitlab.com, the lab workspace's origin; MR 7 written through a fake GitLab under the host's account (#1059)
const workspace = (name: string): Workspace => ({ name, path: `/code/${name}`, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' });
const COMB: CombConfig = { prefix: 'HIVE', workspaces: [workspace('lab')], sources: [], flows: [], commands: [], hiveSource: true, createIn: 'lab' };
const exec: Exec = async () => ({ stdout: 'https://gitlab.com/acme/platform/app.git\n' });
const PAGE = '/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/7';
const MR_URL = 'https://gitlab.com/acme/platform/app/-/merge_requests/7';
const MR = 'projects/acme%2Fplatform%2Fapp/merge_requests/7';
const UPDATED = '2026-10-05T10:00:00.000Z'; // REST's precision, the guard's
const PAGE_UPDATED = '2026-10-05T10:00:00Z'; // GraphQL's, the page's: the same instant
const HEAD = 'a'.repeat(40);
// The MR as GitLab's REST answers it: open, at HEAD, opened by bia (the account is ana in #1060's tests)
const MR_BODY = { state: 'opened', updated_at: UPDATED, sha: HEAD, author: { username: 'bia' } };
const OPEN: Record<string, unknown> = { [`GET ${MR}`]: MR_BODY };
const REFETCHED = 'refetch gitlab.com acme/platform/app #7 again=true';
const NOTIFIED = `notify ${MR_URL}`;
const quiet = { error: (): void => undefined, debug: (): void => undefined, info: (): void => undefined };

interface Served { base: string; calls: GitlabCall[]; events: string[]; warnings: string[]; drafts: () => PrDraft[] }

/** answers: the fake GitLab's, by `${method} ${path}`; account false: the host has none; drafts: the PR's stored ones. events: the refetches
 * and prReview events, in order. */
async function serve(t: TestContext, answers: Record<string, unknown>, { account = true, drafts = [] }: { account?: boolean; drafts?: PrDraft[] } = {}): Promise<Served> {
  const { api, calls } = fakeGitlabApi(answers);
  const events: string[] = [];
  const warnings: string[] = [];
  let file: PrReviewFile = { reviewed: [], drafts };
  const prReviews = {
    read: async () => file,
    update: async (_url: string, edit: (current: PrReviewFile) => PrReviewFile) => {
      file = edit(file);
      return file;
    },
  };
  const refetchGitlab = async (host: string, repository: string, number: number, options?: { again?: boolean }): Promise<RefetchOutcome> => {
    await new Promise((resolve) => setImmediate(resolve)); // a refetch that takes a turn: the answer must wait for it
    events.push(`refetch ${host} ${repository} #${number} again=${String(options?.again)}`);
    return 'changed';
  };
  const deps = {
    requireLive: () => ({ state: initialState(0), runtime: { config: { comb: COMB, gitlabHosts: [] } } }), machineFor: () => fakeMachine({ exec }),
    log: { ...quiet, warn: (line: string) => warnings.push(line) }, readModel: { refetchGitlab }, prReviews,
    notifyPrReview: (url: string) => events.push(`notify ${url}`), gitlab: async () => (account ? api : undefined),
  } as unknown as PrRouteDeps;
  const app = express();
  app.use(express.json());
  registerPrGithubRoutes(app, deps);
  const server = app.listen(0);
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, events, warnings, drafts: () => file.drafts };
}

async function post(url: string, body: unknown): Promise<[number, unknown]> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return [res.status, await res.json()];
}

test('a general comment on a GitLab MR posts its note after the open guard, awaits the MR page\'s refetch past the cooldown, then answers ok (#1059)', async (t) => {
  const s = await serve(t, { ...OPEN, [`POST ${MR}/notes`]: { id: 9 } });
  assert.deepEqual(await post(`${s.base}${PAGE}/comments`, { body: ' looks good\u0007 ' }), [200, { ok: true }]);
  assert.deepEqual(s.calls, [{ method: 'GET', path: MR }, { method: 'POST', path: `${MR}/notes`, body: { body: 'looks good' } }]);
  assert.deepEqual(s.events, [REFETCHED, NOTIFIED], 'the answer waited for the refetch');
  assert.deepEqual(await post(`${s.base}${PAGE}/comments`, { body: ' ' }), [400, { error: `body must be 1 to ${PR_BODY_MAX} characters` }]);
  assert.equal(s.calls.length, 2, 'an empty body never reaches GitLab');
});

test('an edit on a GitLab MR puts the title and the body as description; another updated_at instant, or an unparsable one, is the 409 while the same instant in another precision passes (#1059)', async (t) => {
  const s = await serve(t, { ...OPEN, [`PUT ${MR}`]: { iid: 7 } });
  assert.deepEqual(await post(`${s.base}${PAGE}`, { body: 'new text', updatedAt: PAGE_UPDATED }), [200, { ok: true }]);
  assert.deepEqual(s.calls.at(-1), { method: 'PUT', path: MR, body: { description: 'new text' } });
  assert.deepEqual(await post(`${s.base}${PAGE}`, { title: 'Renamed', updatedAt: UPDATED }), [200, { ok: true }]);
  assert.deepEqual(s.calls.at(-1), { method: 'PUT', path: MR, body: { title: 'Renamed' } });
  const changed = [409, { error: 'o PR mudou no GitHub desde a leitura da página, atualize' }];
  assert.deepEqual(await post(`${s.base}${PAGE}`, { title: 'Late', updatedAt: '2026-10-05T09:59:59Z' }), changed);
  assert.deepEqual(await post(`${s.base}${PAGE}`, { title: 'Late', updatedAt: 'yesterday' }), changed);
  assert.equal(s.calls.filter((call) => call.method === 'PUT').length, 2, 'a stale edit sends nothing');
  assert.deepEqual(s.events, [REFETCHED, NOTIFIED, REFETCHED, NOTIFIED]);
  assert.equal((await post(`${s.base}${PAGE}`, { title: ' ', updatedAt: UPDATED }))[0], 400);
});

test('a GitLab MR\'s comment is refused: merged 409, gone 404, no account or no answer 503, GitLab\'s refusal 502 with its words logged under GitLab (#1059)', async (t) => {
  const merged = await serve(t, { [`GET ${MR}`]: { ...MR_BODY, state: 'merged' } });
  assert.deepEqual(await post(`${merged.base}${PAGE}/comments`, { body: 'late' }), [409, { error: 'PR não está aberto' }]);
  assert.deepEqual(merged.calls.map((call) => call.method), ['GET'], 'nothing written');
  const gone = await serve(t, { [`GET ${MR}`]: new GitlabHttpError(404) });
  assert.deepEqual(await post(`${gone.base}${PAGE}/comments`, { body: 'x' }), [404, { error: 'PR não encontrado' }]);
  const none = await serve(t, OPEN, { account: false });
  assert.deepEqual(await post(`${none.base}${PAGE}/comments`, { body: 'x' }), [503, { error: 'could not reach GitLab' }]);
  const offline = await serve(t, { [`GET ${MR}`]: new TypeError('fetch failed') });
  assert.deepEqual(await post(`${offline.base}${PAGE}/comments`, { body: 'x' }), [503, { error: 'could not reach GitLab' }]);
  const refused = await serve(t, { ...OPEN, [`POST ${MR}/notes`]: new GitlabHttpError(403, '403 Forbidden') });
  assert.deepEqual(await post(`${refused.base}${PAGE}/comments`, { body: 'x' }), [502, { error: 'gitlab api: HTTP 403: 403 Forbidden' }]);
  assert.deepEqual(refused.warnings, ['pr #7: GitLab refused the write: gitlab api: HTTP 403: 403 Forbidden']);
  assert.deepEqual(refused.events, [], 'no prReview on a refusal');
});

const THREAD = 'd'.repeat(40);
const DISCUSSION = `${MR}/discussions/${THREAD}`;
const DIFF_NOTE = { id: 501, type: 'DiffNote', resolvable: true, position: { position_type: 'text', new_path: 'a.txt', new_line: 1 } };
const THREAD_ANSWERS: Record<string, unknown> = {
  ...OPEN, [`GET ${DISCUSSION}`]: { id: THREAD, notes: [DIFF_NOTE] }, [`POST ${DISCUSSION}/notes`]: { id: 10 },
  [`PUT ${DISCUSSION}?resolved=true`]: {}, [`PUT ${DISCUSSION}?resolved=false`]: {},
};
const UNKNOWN = [404, { error: 'conversa desconhecida' }];

test('a reply and a resolve / unresolve on a GitLab MR reach their discussion after the guard and the lookup, then answer as GitHub\'s: prReview and ok, no refetch (#1059)', async (t) => {
  const s = await serve(t, THREAD_ANSWERS);
  assert.deepEqual(await post(`${s.base}${PAGE}/threads/${THREAD}/reply`, { text: ' agreed ' }), [200, { ok: true }]);
  assert.deepEqual(s.calls, [{ method: 'GET', path: MR }, { method: 'GET', path: DISCUSSION }, { method: 'POST', path: `${DISCUSSION}/notes`, body: { body: 'agreed' } }]);
  assert.deepEqual(await post(`${s.base}${PAGE}/threads/${THREAD}/resolve`, { resolved: true }), [200, { ok: true }]);
  assert.deepEqual(await post(`${s.base}${PAGE}/threads/${THREAD}/resolve`, { resolved: false }), [200, { ok: true }]);
  assert.deepEqual(s.calls.filter((call) => call.method === 'PUT').map((call) => call.path), [`${DISCUSSION}?resolved=true`, `${DISCUSSION}?resolved=false`]);
  assert.deepEqual(s.events, [NOTIFIED, NOTIFIED, NOTIFIED]);
  assert.equal((await post(`${s.base}${PAGE}/threads/${THREAD}/reply`, { text: ' ' }))[0], 400);
  assert.equal((await post(`${s.base}${PAGE}/threads/${THREAD}/resolve`, { resolved: 'yes' }))[0], 400);
});

test('a thread a GitLab MR does not have is the 404: a malformed id, a discussion GitLab does not know, a general discussion; a merged MR the 409 (#1059)', async (t) => {
  const s = await serve(t, THREAD_ANSWERS);
  assert.deepEqual(await post(`${s.base}${PAGE}/threads/PRRT_kwDOA/reply`, { text: 'x' }), UNKNOWN);
  const missing = await serve(t, { ...OPEN, [`GET ${DISCUSSION}`]: new GitlabHttpError(404) });
  assert.deepEqual(await post(`${missing.base}${PAGE}/threads/${THREAD}/resolve`, { resolved: true }), UNKNOWN);
  const general = await serve(t, { ...OPEN, [`GET ${DISCUSSION}`]: { id: THREAD, notes: [{ id: 1, type: null, resolvable: false }] } });
  assert.deepEqual(await post(`${general.base}${PAGE}/threads/${THREAD}/reply`, { text: 'x' }), UNKNOWN);
  assert.equal(general.calls.some((call) => call.method !== 'GET'), false, 'nothing written');
  const merged = await serve(t, { ...THREAD_ANSWERS, [`GET ${MR}`]: { ...MR_BODY, state: 'merged' } });
  assert.deepEqual(await post(`${merged.base}${PAGE}/threads/${THREAD}/reply`, { text: 'x' }), [409, { error: 'PR não está aberto' }]);
});

const RETRY = 'POST projects/acme%2Fapp/pipelines/900/retry';
const CHILD_RETRY = 'POST projects/acme%2Finfra/pipelines/950/retry';
const withJobs = (...jobs: unknown[]): Record<string, unknown> => ({ ...OPEN, 'POST graphql': mrCi(pipeline(jobs)) });

test('the checks re-run on a GitLab MR retries each failed pipeline once, its own and a child\'s, then refetches the page and answers how many (#790)', async (t) => {
  const failed = [job(1, 'build', 'FAILED'), job(2, 'test', 'CANCELED'), bridge(3, 'deploy', 'FAILED', 950), commitStatus(4, 'jenkins', 'FAILED', 'https://ci.example.com/1')];
  const s = await serve(t, { ...withJobs(...failed), [RETRY]: {}, [CHILD_RETRY]: {} });
  assert.deepEqual(await post(`${s.base}${PAGE}/checks/rerun`, {}), [200, { ok: true, runs: 2 }]);
  assert.deepEqual(s.calls.map((call) => `${call.method} ${call.path}`), [`GET ${MR}`, 'POST graphql', RETRY, CHILD_RETRY]);
  assert.deepEqual(s.events, [REFETCHED, NOTIFIED]);
  const green = await serve(t, withJobs(job(1, 'build', 'SUCCESS')));
  assert.deepEqual(await post(`${green.base}${PAGE}/checks/rerun`, {}), [200, { ok: true, runs: 0 }]);
});

test('the checks re-run on a GitLab MR is refused: 403 without the right to retry, 409 once merged, 503 with no account, 502 with GitLab\'s words (#790)', async (t) => {
  const rerun = async (s: Served): Promise<[number, unknown]> => post(`${s.base}${PAGE}/checks/rerun`, {});
  const guest = await serve(t, { ...OPEN, 'POST graphql': mrCi(pipeline([job(1, 'build', 'FAILED')], { userPermissions: { updatePipeline: false } })) });
  assert.deepEqual(await rerun(guest), [403, { error: 'sem permissão para re-executar neste repositório' }]);
  assert.deepEqual([guest.calls.length, guest.events], [2, []], 'nothing retried');
  assert.deepEqual(await rerun(await serve(t, { [`GET ${MR}`]: { ...MR_BODY, state: 'merged' } })), [409, { error: 'PR não está aberto' }]);
  assert.deepEqual(await rerun(await serve(t, OPEN, { account: false })), [503, { error: 'could not reach GitLab' }]);
  const refused = await serve(t, { ...withJobs(job(1, 'build', 'FAILED')), [RETRY]: new GitlabHttpError(409, 'already retrying') });
  assert.deepEqual(await rerun(refused), [502, { error: 'gitlab api: HTTP 409: already retrying' }]);
  assert.deepEqual(refused.warnings, ['pr #7: GitLab refused the write: gitlab api: HTTP 409: already retrying']);
});

const BASE = 'b'.repeat(40);
const ANCHOR = { path: 'a.txt', side: 'new' as const, start: 1, end: 1, excerpt: ['two'] };
// The open MR with its newest diff version at HEAD: a.txt's one line changed
const VERSIONED: Record<string, unknown> = {
  ...OPEN, [`GET ${MR}/versions`]: [{ id: 12, head_commit_sha: HEAD, base_commit_sha: BASE, start_commit_sha: BASE }],
  [`GET ${MR}/versions/12?unidiff=true`]: { id: 12, head_commit_sha: HEAD, state: 'collected', diffs: [{ old_path: 'a.txt', new_path: 'a.txt', diff: '@@ -1 +1 @@\n-one\n+two\n' }] },
};
const POSITION = { base_sha: BASE, start_sha: BASE, head_sha: HEAD, position_type: 'text', old_path: 'a.txt', new_path: 'a.txt', new_line: 1 };
const STALE = [409, { error: 'o PR mudou desde a leitura da página, atualize' }];

test('a line comment on a GitLab MR opens a diff discussion at the newest version\'s position, then answers as a reply does: prReview and ok, no refetch (#1060)', async (t) => {
  const s = await serve(t, { ...VERSIONED, [`POST ${MR}/discussions`]: { id: 'e'.repeat(40) } });
  assert.deepEqual(await post(`${s.base}${PAGE}/comment`, { head: HEAD, anchor: ANCHOR, text: ' why? ' }), [200, { ok: true }]);
  assert.deepEqual(s.calls.at(-1), { method: 'POST', path: `${MR}/discussions`, body: { body: 'why?', position: POSITION } });
  assert.deepEqual(s.events, [NOTIFIED]);
  assert.equal((await post(`${s.base}${PAGE}/comment`, { head: 'x', anchor: ANCHOR, text: 'x' }))[0], 400);
});

test('a line comment on a GitLab MR is refused with nothing written: a head that moved or a line off the diff 409, a merged MR 409, no account 503 (#1060)', async (t) => {
  const s = await serve(t, VERSIONED);
  assert.deepEqual(await post(`${s.base}${PAGE}/comment`, { head: 'c'.repeat(40), anchor: ANCHOR, text: 'x' }), STALE);
  assert.deepEqual(await post(`${s.base}${PAGE}/comment`, { head: HEAD, anchor: { ...ANCHOR, start: 5, end: 5 }, text: 'x' }), STALE);
  assert.equal(s.calls.some((call) => call.method !== 'GET'), false);
  assert.deepEqual(s.events, []);
  const merged = await serve(t, { ...VERSIONED, [`GET ${MR}`]: { ...MR_BODY, state: 'merged' } });
  assert.deepEqual(await post(`${merged.base}${PAGE}/comment`, { head: HEAD, anchor: ANCHOR, text: 'x' }), [409, { error: 'PR não está aberto' }]);
  const none = await serve(t, VERSIONED, { account: false });
  assert.deepEqual(await post(`${none.base}${PAGE}/comment`, { head: HEAD, anchor: ANCHOR, text: 'x' }), [503, { error: 'could not reach GitLab' }]);
});

const DRAFT: PrDraft = { id: 'd1', anchor: ANCHOR, text: 'why?' };
// The account is ana; the MR is bia's
const REVIEWABLE: Record<string, unknown> = {
  ...VERSIONED, 'GET user': { username: 'ana' }, [`GET ${MR}/draft_notes`]: [], [`POST ${MR}/draft_notes`]: { id: 31 },
  [`POST ${MR}/approve`]: {}, [`POST ${MR}/draft_notes/bulk_publish`]: {}, [`DELETE ${MR}/draft_notes/31`]: {},
  [`GET ${MR}/reviewers`]: [{ user: { username: 'ana' }, state: 'requested_changes' }],
};
const writesOf = (calls: GitlabCall[]): GitlabCall[] => calls.filter((call) => call.method !== 'GET');
const DOWNGRADED = 'o GitLab publicou a revisão mas não marcou mudanças pedidas (registrou reviewed)';

test('a review on a GitLab MR publishes the stored drafts with its event and summary, clears them, awaits the refetch, then answers ok (#1060)', async (t) => {
  const s = await serve(t, REVIEWABLE, { drafts: [DRAFT] });
  assert.deepEqual(await post(`${s.base}${PAGE}/review`, { head: HEAD, event: 'approve', body: 'ship it' }), [200, { ok: true }]);
  assert.deepEqual(writesOf(s.calls), [
    { method: 'POST', path: `${MR}/draft_notes`, body: { note: 'why?', position: POSITION } },
    { method: 'POST', path: `${MR}/approve`, body: { sha: HEAD } },
    { method: 'POST', path: `${MR}/draft_notes/bulk_publish`, body: { note: 'ship it' } },
  ]);
  assert.deepEqual(s.drafts(), []);
  assert.deepEqual(s.events, [REFETCHED, NOTIFIED], 'the answer waited for the refetch');
});

test('a review on one\'s own GitLab MR 400, at a head that moved 409, with nothing to send 409: no GitLab write, the drafts stay (#1060)', async (t) => {
  const own = await serve(t, { ...REVIEWABLE, [`GET ${MR}`]: { ...MR_BODY, author: { username: 'ana' } } }, { drafts: [DRAFT] });
  for (const event of ['approve', 'request_changes']) {
    assert.deepEqual(await post(`${own.base}${PAGE}/review`, { head: HEAD, event, body: 'x' }), [400, { error: 'não dá para aprovar o próprio PR, nem pedir mudanças nele' }], event);
  }
  const moved = await serve(t, REVIEWABLE, { drafts: [DRAFT] });
  assert.deepEqual(await post(`${moved.base}${PAGE}/review`, { head: 'c'.repeat(40), event: 'comment', body: '' }), STALE);
  for (const s of [own, moved]) {
    assert.deepEqual(writesOf(s.calls), []);
    assert.deepEqual(s.drafts(), [DRAFT]);
    assert.deepEqual(s.events, []);
  }
  const empty = await serve(t, REVIEWABLE);
  assert.deepEqual(await post(`${empty.base}${PAGE}/review`, { head: HEAD, event: 'comment', body: '' }), [409, { error: 'nothing to send: a comment review needs a summary or a draft' }]);
  assert.deepEqual(empty.calls, [], 'nothing to send reaches no GitLab');
});

test('a draft GitLab refuses answers 502 with its words and the draft, publishes nothing and keeps the drafts; a merged MR 409, no account 503 (#1060)', async (t) => {
  const refused = await serve(t, { ...REVIEWABLE, [`POST ${MR}/draft_notes`]: new GitlabHttpError(400, 'note is invalid') }, { drafts: [DRAFT] });
  assert.deepEqual(await post(`${refused.base}${PAGE}/review`, { head: HEAD, event: 'comment', body: '' }), [502, { error: 'gitlab api: HTTP 400: note is invalid (rascunho em a.txt:1)' }]);
  assert.equal(refused.calls.some((call) => call.path.endsWith('/bulk_publish')), false);
  assert.deepEqual(refused.drafts(), [DRAFT]);
  assert.deepEqual(refused.events, []);
  const merged = await serve(t, { ...REVIEWABLE, [`GET ${MR}`]: { ...MR_BODY, state: 'merged' } }, { drafts: [DRAFT] });
  assert.deepEqual(await post(`${merged.base}${PAGE}/review`, { head: HEAD, event: 'comment', body: '' }), [409, { error: 'PR não está aberto' }]);
  const none = await serve(t, REVIEWABLE, { account: false, drafts: [DRAFT] });
  assert.deepEqual(await post(`${none.base}${PAGE}/review`, { head: HEAD, event: 'comment', body: '' }), [503, { error: 'could not reach GitLab' }]);
});

test('a change request GitLab recorded as reviewed answers its 502 after publishing: the drafts are cleared, the page refetched, the downgrade logged (#1060)', async (t) => {
  const s = await serve(t, { ...REVIEWABLE, [`GET ${MR}/reviewers`]: [{ user: { username: 'ana' }, state: 'reviewed' }] }, { drafts: [DRAFT] });
  assert.deepEqual(await post(`${s.base}${PAGE}/review`, { head: HEAD, event: 'request_changes', body: 'fix it' }), [502, { error: DOWNGRADED }]);
  assert.deepEqual(writesOf(s.calls).at(-1), { method: 'POST', path: `${MR}/draft_notes/bulk_publish`, body: { note: 'fix it', reviewer_state: 'requested_changes' } });
  assert.deepEqual(s.drafts(), []);
  assert.deepEqual(s.events, [REFETCHED, NOTIFIED]);
  assert.deepEqual(s.warnings, [`pr #7: ${DOWNGRADED}`]);
});
