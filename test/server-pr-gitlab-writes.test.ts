import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { GitlabHttpError } from '../src/gitlab/api.js';
import { initialState } from '../src/orchestrator.js';
import type { RefetchOutcome } from '../src/read-model/loop.js';
import type { PrRouteDeps } from '../src/server-pr.js';
import { registerPrGithubRoutes } from '../src/server-pr-github.js';
import { type CombConfig, type Exec, PR_BODY_MAX, type Workspace } from '../src/types.js';
import { fakeGitlabApi, type GitlabCall } from './fake-gitlab.js';
import { fakeMachine } from './fake-machine.js';

// acme/platform/app on gitlab.com, the lab workspace's origin; MR 7 written through a fake GitLab under the host's account (#1059)
const workspace = (name: string): Workspace => ({ name, path: `/code/${name}`, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' });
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
const NOT_READ = [409, { error: 'GitLab issues and PR pages are not read yet' }];
const quiet = { error: (): void => undefined, debug: (): void => undefined, info: (): void => undefined };

interface Served { base: string; calls: GitlabCall[]; events: string[]; warnings: string[] }

/** answers: the fake GitLab's, by `${method} ${path}`; account false: the host has none. events: the refetches and prReview events, in order. */
async function serve(t: TestContext, answers: Record<string, unknown>, { account = true }: { account?: boolean } = {}): Promise<Served> {
  const { api, calls } = fakeGitlabApi(answers);
  const events: string[] = [];
  const warnings: string[] = [];
  const refetchGitlab = async (host: string, repository: string, number: number, options?: { again?: boolean }): Promise<RefetchOutcome> => {
    await new Promise((resolve) => setImmediate(resolve)); // a refetch that takes a turn: the answer must wait for it
    events.push(`refetch ${host} ${repository} #${number} again=${String(options?.again)}`);
    return 'changed';
  };
  const deps = {
    requireLive: () => ({ state: initialState(0), runtime: { config: { comb: COMB, gitlabHosts: [] } } }), machineFor: () => fakeMachine({ exec }),
    log: { ...quiet, warn: (line: string) => warnings.push(line) }, readModel: { refetchGitlab },
    notifyPrReview: (url: string) => events.push(`notify ${url}`), gitlab: async () => (account ? api : undefined),
  } as unknown as PrRouteDeps;
  const app = express();
  app.use(express.json());
  registerPrGithubRoutes(app, deps);
  const server = app.listen(0);
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, events, warnings };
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

test('the review, the line comment and the merge stay the 409 on a GitLab MR, with no GitLab call (#1059)', async (t) => {
  const s = await serve(t, OPEN);
  for (const route of ['review', 'comment', 'merge']) assert.deepEqual(await post(`${s.base}${PAGE}/${route}`, {}), NOT_READ, route);
  assert.deepEqual(s.calls, []);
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

test('the checks re-run on a GitLab MR is the 409 with its words, before any GitLab call (#1059)', async (t) => {
  const s = await serve(t, OPEN);
  assert.deepEqual(await post(`${s.base}${PAGE}/checks/rerun`, {}), [409, { error: 'GitLab PR checks are not read yet' }]);
  assert.deepEqual(s.calls, []);
});
