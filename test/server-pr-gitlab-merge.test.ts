import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { GitlabHttpError } from '../src/gitlab/api.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { RefetchOutcome } from '../src/read-model/loop.js';
import type { PrRouteDeps } from '../src/server-pr.js';
import { registerPrGithubRoutes } from '../src/server-pr-github.js';
import type { CombConfig, Exec, HiveEvent, Stage, State, Task, Workspace } from '../src/types.js';
import { fakeGitlabApi, type GitlabCall } from './fake-gitlab.js';
import { fakeMachine } from './fake-machine.js';
import { approvalsOf } from './fixtures/approvals.js';
import { flowed } from './fixtures/main-flow.js';
import { withWork } from './fixtures/work.js';

// acme/platform/app on gitlab.com, the lab workspace's origin; MR 7 merged through a fake GitLab under the host's account (#1061)
const workspace = (name: string): Workspace => ({ name, path: `/code/${name}`, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' });
const COMB: CombConfig = { prefix: 'HIVE', workspaces: [workspace('lab')], sources: [], flows: [], commands: [], hiveSource: true, createIn: 'lab' };
const exec: Exec = async () => ({ stdout: 'https://gitlab.com/acme/platform/app.git\n' });
const MERGE = '/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/7/merge';
const MR_URL = 'https://gitlab.com/acme/platform/app/-/merge_requests/7';
const PROJECT = 'projects/acme%2Fplatform%2Fapp';
const MR = `${PROJECT}/merge_requests/7`;
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const mrOf = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ state: 'opened', sha: HEAD, draft: false, detailed_merge_status: 'mergeable', user: { can_merge: true }, ...extra });
const MERGEABLE: Record<string, unknown> = {
  [`GET ${MR}`]: mrOf(), [`GET ${PROJECT}`]: { merge_method: 'merge', squash_option: 'default_off' }, [`PUT ${MR}/merge`]: { state: 'merged' },
};
const READS = [{ method: 'GET', path: MR }, { method: 'GET', path: PROJECT }];
const REFETCHED = 'refetch gitlab.com acme/platform/app #7 again=true';
const NOTIFIED = `notify ${MR_URL}`;
const STALE = [409, { error: 'o PR mudou desde a última leitura, atualize' }];
const noop = (): void => undefined;

// Task 1 holds MR 7 open on its live record and awaits approval (#592)
const TASK: Task = { item: { itemId: 'local:1', id: 'HIVE-1', title: 'Task 1', body: '', url: '' }, stage: 'fila', boardColumn: '', auto: true, created: true, workspace: 'lab' };
const awaitingIn = (onApprove: Stage['onApprove'], result: Record<string, unknown> = {}): State => withWork(
  { ...initialState(0), ...flowed([{ name: 'fila', from: {}, prompt: 'Task {id}', approval: true, onApprove }]), localCount: 1, tasks: [TASK] }, 'local:1',
  { approval: { since: '2026-10-05T09:00:00.000Z' } }, { prs: [{ url: MR_URL, state: 'open' }], result },
);
const AWAITING = awaitingIn(['merge']);

interface Served { base: string; calls: GitlabCall[]; events: string[]; warnings: string[]; infos: string[] }

/** answers: the fake GitLab's, by `${method} ${path}`; account false: the host has none; state: the live state, an MR on no task by default.
 * events: the dispatched events' types, the refetches and the prReview events, in order. A prStates is applied as the server's reducer would,
 * so markMerged reads the MR merged. */
async function serve(t: TestContext, answers: Record<string, unknown>, { account = true, state = initialState(0) }: { account?: boolean; state?: State } = {}): Promise<Served> {
  const { api, calls } = fakeGitlabApi(answers);
  const events: string[] = [];
  const warnings: string[] = [];
  const infos: string[] = [];
  let live = state;
  const refetchGitlab = async (host: string, repository: string, number: number, options?: { again?: boolean }): Promise<RefetchOutcome> => {
    await new Promise((resolve) => setImmediate(resolve)); // a refetch that takes a turn: the answer must wait for it
    events.push(`refetch ${host} ${repository} #${number} again=${String(options?.again)}`);
    return 'changed';
  };
  const dispatch = async (event: HiveEvent): Promise<[]> => {
    events.push(event.type);
    if (event.type === 'prStates') live = reduce(live, event).state;
    return [];
  };
  const deps = {
    requireLive: () => ({ state: live, runtime: { config: { comb: COMB, gitlabHosts: [] } } }), machineFor: () => fakeMachine({ exec }), dispatch,
    log: { error: noop, debug: noop, info: (line: string) => infos.push(line), warn: (line: string) => warnings.push(line) }, readModel: { refetchGitlab },
    approvals: approvalsOf(() => live, COMB, dispatch), notifyPrReview: (url: string) => events.push(`notify ${url}`), gitlab: async () => (account ? api : undefined),
  } as unknown as PrRouteDeps;
  const app = express();
  app.use(express.json());
  registerPrGithubRoutes(app, deps);
  const server = app.listen(0);
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, events, warnings, infos };
}

async function merge(s: Served, body: unknown): Promise<[number, unknown]> {
  const res = await fetch(`${s.base}${MERGE}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return [res.status, await res.json()];
}
const puts = (s: Served): GitlabCall[] => s.calls.filter((call) => call.method === 'PUT');

test('a mergeable GitLab MR merges at the head with squash false for merge and true for squash, awaits the MR page\'s refetch, then answers ok (#1061)', async (t) => {
  const s = await serve(t, MERGEABLE);
  assert.deepEqual(await merge(s, { method: 'merge', head: HEAD }), [200, { ok: true }]);
  assert.deepEqual(s.calls, [...READS, { method: 'PUT', path: `${MR}/merge`, body: { sha: HEAD, squash: false } }]);
  assert.deepEqual(await merge(s, { method: 'squash', head: HEAD }), [200, { ok: true }]);
  assert.deepEqual(s.calls.at(-1), { method: 'PUT', path: `${MR}/merge`, body: { sha: HEAD, squash: true } });
  assert.deepEqual(s.events, [REFETCHED, NOTIFIED, REFETCHED, NOTIFIED], 'no task: no prStates, no approve; the answer waited for the refetch');
  assert.deepEqual(s.infos, ['pr #7 merged from the Hive (merge)', 'pr #7 merged from the Hive (squash)']);
});

test('a GitLab merge on a task\'s MR awaiting approval marks it merged and approves the task, before the refetch and the answer (#1061, #592)', async (t) => {
  const s = await serve(t, MERGEABLE, { state: AWAITING });
  assert.deepEqual(await merge(s, { method: 'merge', head: HEAD }), [200, { ok: true }]);
  assert.deepEqual(s.events, ['prStates', 'approve', REFETCHED, NOTIFIED]);
});

test('a method the project does not allow now is 400, a bad body 400 before any GitLab call, and no merge goes out (#1061)', async (t) => {
  const s = await serve(t, { ...MERGEABLE, [`GET ${PROJECT}`]: { merge_method: 'merge', squash_option: 'never' } });
  const refused = [400, { error: 'método de merge não permitido neste repositório' }];
  assert.deepEqual(await merge(s, { method: 'squash', head: HEAD }), refused);
  assert.deepEqual(await merge(s, { method: 'rebase', head: HEAD }), refused);
  assert.deepEqual(puts(s), []);
  const before = s.calls.length;
  assert.deepEqual(await merge(s, { method: 'fast', head: HEAD }), [400, { error: 'method (merge, squash ou rebase) e head são obrigatórios' }]);
  assert.deepEqual(await merge(s, { method: 'merge', head: 'abc' }), [400, { error: 'method (merge, squash ou rebase) e head são obrigatórios' }]);
  assert.equal(s.calls.length, before, 'a bad body never reaches GitLab');
});

test('a head other than the guard\'s is 409 with no project read and no merge; GitLab\'s own 409 on the merge is that same 409 (#1061)', async (t) => {
  const s = await serve(t, MERGEABLE);
  assert.deepEqual(await merge(s, { method: 'merge', head: OTHER_HEAD }), STALE);
  assert.deepEqual(s.calls, [{ method: 'GET', path: MR }]);
  const moved = await serve(t, { ...MERGEABLE, [`PUT ${MR}/merge`]: new GitlabHttpError(409, 'SHA does not match HEAD of source branch') });
  assert.deepEqual(await merge(moved, { method: 'merge', head: HEAD }), STALE);
  assert.deepEqual(moved.events, [], 'nothing marked, no prReview');
});

test('GitLab\'s blockers are 409 with their words and no merge: draft, conflict, blocked, behind, still computing (#1061)', async (t) => {
  const cases: [Record<string, unknown>, string][] = [
    [{ detailed_merge_status: 'draft_status' }, 'rascunho'], [{ draft: true }, 'rascunho'], [{ detailed_merge_status: 'conflict' }, 'em conflito'],
    [{ detailed_merge_status: 'blocked_status' }, 'bloqueado pelas regras do repositório'], [{ detailed_merge_status: 'ci_must_pass' }, 'bloqueado pelas regras do repositório'],
    [{ detailed_merge_status: 'need_rebase' }, 'atrás da base'], [{ detailed_merge_status: 'checking' }, 'ainda calculando'],
  ];
  for (const [extra, words] of cases) {
    const s = await serve(t, { ...MERGEABLE, [`GET ${MR}`]: mrOf(extra) });
    assert.deepEqual(await merge(s, { method: 'merge', head: HEAD }), [409, { error: `PR não pode ser mergeado: ${words}` }], JSON.stringify(extra));
    assert.deepEqual(puts(s), [], JSON.stringify(extra));
  }
});

test('can_merge false is 403 with no project read and no merge (#1061, #854)', async (t) => {
  const s = await serve(t, { ...MERGEABLE, [`GET ${MR}`]: mrOf({ user: { can_merge: false } }) });
  assert.deepEqual(await merge(s, { method: 'merge', head: HEAD }), [403, { error: 'sem permissão de escrita neste repositório' }]);
  assert.deepEqual(s.calls, [{ method: 'GET', path: MR }]);
});

test('a merged MR counts as this merge with no merge call and approves the task awaiting it; a closed or locked one is 409 (#1061, #849)', async (t) => {
  const merged = await serve(t, { [`GET ${MR}`]: mrOf({ state: 'merged', detailed_merge_status: 'not_open' }) }, { state: AWAITING });
  assert.deepEqual(await merge(merged, { method: 'merge', head: OTHER_HEAD }), [200, { ok: true }]);
  assert.deepEqual(merged.calls, [{ method: 'GET', path: MR }]);
  assert.deepEqual(merged.events, ['prStates', 'approve', NOTIFIED]);
  assert.deepEqual(merged.infos, ['pr #7 already merged, counted as merged']);
  for (const state of ['closed', 'locked']) {
    const s = await serve(t, { [`GET ${MR}`]: mrOf({ state, detailed_merge_status: 'not_open' }) });
    assert.deepEqual(await merge(s, { method: 'merge', head: HEAD }), [409, { error: 'PR não está aberto' }], state);
    assert.deepEqual(s.events, [], state);
  }
});

test('a GitLab merge is refused: no account 503, a gone MR 404, GitLab\'s 405 on the merge 502 with its words logged under GitLab (#1061)', async (t) => {
  const none = await serve(t, MERGEABLE, { account: false });
  assert.deepEqual(await merge(none, { method: 'merge', head: HEAD }), [503, { error: 'could not reach GitLab' }]);
  const gone = await serve(t, { [`GET ${MR}`]: new GitlabHttpError(404) });
  assert.deepEqual(await merge(gone, { method: 'merge', head: HEAD }), [404, { error: 'PR não encontrado' }]);
  const refused = await serve(t, { ...MERGEABLE, [`PUT ${MR}/merge`]: new GitlabHttpError(405, '405 Method Not Allowed') }, { state: AWAITING });
  assert.deepEqual(await merge(refused, { method: 'merge', head: HEAD }), [502, { error: 'gitlab api: HTTP 405: 405 Method Not Allowed' }]);
  assert.deepEqual(refused.warnings, ['pr #7: GitLab refused the write: gitlab api: HTTP 405: 405 Method Not Allowed']);
  assert.deepEqual(refused.events, [], 'nothing marked, no approve, no prReview');
});

test('a GitLab merge records the MR merged and keeps the approval where tasks are still to create, and where the stage merges nothing (#1240)', async (t) => {
  for (const state of [awaitingIn(['createTasks', 'merge'], { decomposition: 'd.md' }), awaitingIn([])]) {
    const s = await serve(t, MERGEABLE, { state });
    assert.deepEqual(await merge(s, { method: 'merge', head: HEAD }), [200, { ok: true }]);
    assert.deepEqual(s.events, ['prStates', REFETCHED, NOTIFIED]);
  }
});

test('a merge by hand of a PR the task\'s approval is merging is 409, and nothing is asked of the host (#1240)', async (t) => {
  const merge7 = (state: 'checks' | 'merged'): State => ({
    ...AWAITING, activities: AWAITING.activities.map((a) => ({ ...a, approval: { since: '2026-10-05T09:00:00.000Z', merge: { state: 'running' as const, prs: [{ url: MR_URL, method: 'merge' as const, head: HEAD, state }] } } })),
  });
  const s = await serve(t, MERGEABLE, { state: merge7('checks') });
  assert.deepEqual(await merge(s, { method: 'merge', head: HEAD }), [409, { error: 'a aprovação está mergeando os PRs da tarefa' }]);
  assert.deepEqual([s.calls, s.events], [[], []]);
  const past = await serve(t, MERGEABLE, { state: merge7('merged') });
  assert.equal((await merge(past, { method: 'merge', head: HEAD }))[0], 200);
});
