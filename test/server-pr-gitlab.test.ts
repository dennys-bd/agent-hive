import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { DIFF_MAX_BYTES } from '../src/diff.js';
import { type GitlabAnswer, type GitlabApi, GitlabHttpError } from '../src/gitlab/api.js';
import { initialState } from '../src/orchestrator.js';
import { createReadModelLoop } from '../src/read-model/loop.js';
import { type PrRouteDeps, registerPrRoutes } from '../src/server-pr.js';
import type { RepoReadModel } from '../src/server-repos.js';
import type { CombConfig, Exec, PrChanges, PrData, PrReviewFile, State, Task, Workspace } from '../src/types.js';
import { fakeMachine } from './fake-machine.js';
import { job, mrCi, pipeline } from './fixtures/gitlab-ci.js';
import { withWork } from './fixtures/work.js';
import { until } from './pr-server.js';
import { closesPath, fakeGitlab, type GitlabCall, type GitlabCiAnswers, GL_HEAD, GL_PROJECT_PATH, GL_SETTINGS, GL_SOURCE, mrDetailNode, mrPageAnswer, NOW, T2, tempModel } from './read-model/fixtures.js';

// acme/platform/app on gitlab.com, the lab workspace's origin, read under ana's account through a real loop and a fake GitLab
const workspace = (name: string): Workspace => ({ name, path: `/code/${name}`, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' });
const COMB: CombConfig = { prefix: 'HIVE', workspaces: [workspace('lab')], sources: [], flows: [], commands: [], hiveSource: true, createIn: 'lab' };
const noGh = async (): Promise<never> => assert.fail('gh on a GitLab MR');
const exec: Exec = async () => ({ stdout: 'https://gitlab.com/acme/platform/app.git\n' });
const PAGE = '/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/7';
const REST: Record<string, unknown> = { [GL_PROJECT_PATH]: GL_SETTINGS, [closesPath(7)]: [] };
const NOT_READ = [409, { error: 'GitLab issues and PR pages are not read yet' }];
const quiet = { error: (): void => undefined, warn: (): void => undefined, debug: (): void => undefined, info: (): void => undefined };
// #1058: MR 7's changes as GitLab's REST answers them: version 12 at GL_HEAD with a.txt modified, one thread by bob on its new line 1, 2 behind
const MR_ROUTE = `${GL_PROJECT_PATH}/merge_requests/7`;
const VERSIONS = `${MR_ROUTE}/versions`;
const VERSION = `${MR_ROUTE}/versions/12?unidiff=true`;
const DISCUSSIONS = `${MR_ROUTE}/discussions?per_page=100`;
const MR_READ = `${MR_ROUTE}?include_diverged_commits_count=true`;
const CHANGE_READS = new Set([VERSIONS, VERSION, DISCUSSIONS, MR_READ]);
const ENTRY = { old_path: 'a.txt', new_path: 'a.txt', a_mode: '100644', b_mode: '100644', new_file: false, renamed_file: false, deleted_file: false, diff: '@@ -1 +1 @@\n-one\n+two\n' };
const VERSION_BODY = { id: 12, head_commit_sha: GL_HEAD, state: 'collected', diffs: [ENTRY] };
const POSITION = { position_type: 'text', old_path: 'a.txt', new_path: 'a.txt', head_sha: GL_HEAD, old_line: null, new_line: 1, line_range: null };
const NOTE = { id: 501, type: 'DiffNote', body: 'why?', author: { username: 'bob' }, created_at: T2, system: false, resolvable: true, resolved: false, position: POSITION };
const CHANGES: Record<string, unknown> = {
  [VERSIONS]: [{ id: 12 }, { id: 11 }], [VERSION]: VERSION_BODY, [DISCUSSIONS]: [{ id: 'd1', individual_note: false, notes: [NOTE] }],
  [MR_READ]: { sha: GL_HEAD, diverged_commits_count: 2 },
};
const MOVED = 'c'.repeat(40);
const TOO_LARGE = [413, { error: 'diff grande demais para o visualizador' }];
const UNREACHABLE = [503, { error: 'could not reach GitLab' }];
const mrPage = (): unknown => mrPageAnswer(mrDetailNode(7, T2));

/** rest: more REST answers by path; account false: no GitLab account for the changes; get: a GitLab get in front of the fake's; review: the
 * PR review file the route reads and writes; state: the live state (no task by default); ci: the job reads' answers (#790); exec: the machine's (the origin's URL by default). */
interface ServeOptions { rest?: Record<string, unknown>; account?: false; get?: (path: string, fallback: GitlabApi['get']) => Promise<GitlabAnswer>; review?: PrReviewFile; state?: State; exec?: Exec; ci?: GitlabCiAnswers }
interface Served { base: string; calls: GitlabCall[]; gets: string[]; review(): PrReviewFile }

async function serve(t: TestContext, answers: unknown[], options: ServeOptions = {}): Promise<Served> {
  const db = await tempModel(t);
  const fake = fakeGitlab(answers, { ...REST, ...options.rest }, options.ci);
  const { get: before } = options;
  const api: GitlabApi = before === undefined ? fake.api : { ...fake.api, get: (path) => before(path, fake.api.get) };
  const loop = createReadModelLoop({
    db, access: async () => undefined, repositories: async () => [], gitlabRepositories: async () => [], jiraSources: async () => [], clickupSources: async () => [],
    notify: () => undefined, log: quiet, now: NOW, reportRetry: async () => undefined, gitlab: { access: async () => ({ source: GL_SOURCE, api }) },
  });
  t.after(() => loop.stop());
  const readModel: RepoReadModel = {
    db, source: async (ref) => (ref.host === 'github.com' ? undefined : GL_SOURCE), refetch: loop.refetch, refetchGitlab: loop.refetchGitlab, notify: () => undefined,
  };
  let review: PrReviewFile = options.review ?? { reviewed: [], drafts: [] };
  const prReviews = { read: async () => review, update: async (_url: string, edit: (file: PrReviewFile) => PrReviewFile) => { review = edit(review); } };
  const deps = {
    requireLive: () => ({ state: options.state ?? initialState(0), runtime: { config: { comb: COMB, gitlabHosts: [] } } }), machineFor: () => fakeMachine({ exec: options.exec ?? exec }), log: quiet, readModel,
    prReviews, notifyPrReview: () => undefined,
    github: () => ({ gql: noGh, gqlJson: noGh, gh: noGh }), // an MR never reaches gh
    gitlab: async () => (options.account === false ? undefined : api),
  } as unknown as PrRouteDeps;
  const app = express();
  registerPrRoutes(app, deps);
  const server = app.listen(0);
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls: fake.calls, gets: fake.gets, review: () => review };
}

async function get(url: string): Promise<[number, unknown]> {
  const res = await fetch(url);
  return [res.status, await res.json()];
}
const changesOf = (base: string, query = ''): Promise<[number, unknown]> => get(`${base}${PAGE}/changes${query}`);

test('GET an MR\'s page answers its PrData from GitLab, with no checks while its pipeline has no job, on its host\'s link; …/checks answers none; a second open within the cooldown reads the model only (#1056)', async (t) => {
  const { base, calls } = await serve(t, [mrPageAnswer(mrDetailNode(7, T2))]);
  const [status, body] = await get(`${base}${PAGE}`);
  assert.equal(status, 200);
  const data = body as PrData;
  assert.deepEqual({
    url: data.url, number: data.number, title: data.title, state: data.state, headRef: data.headRef, baseRef: data.baseRef, headOwner: data.headOwner,
    baseOwner: data.baseOwner, commits: data.commits, additions: data.additions, deletions: data.deletions, methods: data.methods, viewer: data.viewer,
    canPush: data.canPush, canEdit: data.canEdit, closes: data.closes, reviewRequests: data.reviewRequests,
  }, {
    url: 'https://gitlab.com/acme/platform/app/-/merge_requests/7', number: 7, title: 'MR 7', state: 'open', headRef: 'feature', baseRef: 'main', headOwner: 'bob',
    baseOwner: 'acme/platform', commits: 3, additions: 10, deletions: 4, methods: ['merge', 'squash'], viewer: 'ana', canPush: true, canEdit: true, closes: [], reviewRequests: [],
  });
  assert.equal('checks' in data, false);
  assert.deepEqual(await get(`${base}${PAGE}/checks`), [200, { mergeState: 'clean', updatedAt: T2 }]);
  assert.equal((await get(`${base}${PAGE}`))[0], 200);
  assert.equal(calls.length, 1, 'the second open is within REFETCH_COOLDOWN_MS: no GitLab call');
});

test('GET an MR\'s page and its …/checks answer its pipeline\'s jobs (#790)', async (t) => {
  const page = mrPageAnswer(mrDetailNode(7, T2, { headPipeline: { status: 'FAILED' } }));
  const { base } = await serve(t, [page], { ci: { jobs: [mrCi(pipeline([job(1, 'build', 'FAILED')]))] } });
  const checks = { state: 'failure', items: [{ name: 'build', state: 'failure', url: 'https://gitlab.com/acme/app/-/jobs/1' }] };
  assert.deepEqual(((await get(`${base}${PAGE}`))[1] as PrData).checks, checks);
  assert.deepEqual(await get(`${base}${PAGE}/checks`), [200, { mergeState: 'clean', updatedAt: T2, checks }]);
});

const MR_URL = 'https://gitlab.com/acme/platform/app/-/merge_requests/7';
const WORKTREE = '/code/lab/.hive/worktrees/hive-1';

test('GET a GitLab MR in conflict lists its conflicted files from its task\'s worktree against the workspace\'s base remote, as a GitHub PR\'s (#1061)', async (t) => {
  const gits: string[][] = [];
  const conflicting: Exec = async (file, args, opts) => {
    if (args.includes('fetch')) {
      gits.push(args);
      return { stdout: '' };
    }
    if (args.includes('merge-tree')) {
      gits.push(args);
      throw Object.assign(new Error('exit 1'), { code: 1, stdout: 'f00d\na.txt\n' }); // git merge-tree's exit 1: a merge with conflicts
    }
    return exec(file, args, opts);
  };
  const task: Task = { item: { itemId: 'local:1', id: 'HIVE-1', title: 'Task 1', body: '', url: '' }, stage: 'fila', boardColumn: '', auto: true, created: true, workspace: 'lab' };
  const state = withWork({ ...initialState(0), localCount: 1, tasks: [task] }, 'local:1', { worktree: WORKTREE }, { prs: [{ url: MR_URL, state: 'open' }] });
  const { base } = await serve(t, [mrPageAnswer(mrDetailNode(7, T2, { detailedMergeStatus: 'CONFLICT' }))], { state, exec: conflicting });
  const [status, body] = await get(`${base}${PAGE}`);
  assert.equal(status, 200);
  assert.deepEqual([(body as PrData).mergeState, (body as PrData).conflicts], ['conflicts', ['a.txt']]);
  assert.deepEqual(gits, [
    ['-C', WORKTREE, 'fetch', 'origin', 'main'],
    ['-C', WORKTREE, 'merge-tree', '--write-tree', '--name-only', '--no-messages', 'origin/main', GL_HEAD],
  ]);
});

test('an MR GitLab does not have is the 404 and a failed read the 503; the review file and its writes stay the 409 on GitLab (#1056, #1058)', async (t) => {
  const { base } = await serve(t, [mrPageAnswer(null), new Error('gitlab api: HTTP 502')]);
  assert.deepEqual(await get(`${base}/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/9`), [404, { error: 'PR não encontrado' }]);
  assert.deepEqual(await get(`${base}/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/10`), [503, { error: 'could not reach GitLab' }]);
  assert.deepEqual(await get(`${base}${PAGE}/checks`), [404, { error: 'PR não encontrado' }], 'checks answer from the model alone');
  assert.deepEqual(await get(`${base}${PAGE}/review`), NOT_READ);
  const res = await fetch(`${base}${PAGE}/reviewed`, { method: 'POST' });
  assert.deepEqual([res.status, await res.json()], NOT_READ);
});

test('GET …/changes of a GitLab MR reads its newest version, its discussions, then the MR, and answers its PrChanges (#1058)', async (t) => {
  const { base, gets } = await serve(t, [mrPage()], { rest: CHANGES });
  const [status, body] = await changesOf(base);
  assert.equal(status, 200);
  const changes = body as PrChanges;
  assert.deepEqual({ ...changes, files: changes.files.map((f) => [f.path, f.status, f.hunks.length]) }, {
    head: GL_HEAD, files: [['a.txt', 'modified', 1]], truncated: false, behindBy: 2, reviewRequests: [],
    threads: [{
      id: 'd1', anchor: { path: 'a.txt', side: 'new', start: 1, end: 1 }, outdated: false, resolved: false, subject: 'line', more: false,
      comments: [{ id: '501', author: 'bob', at: T2, text: 'why?' }],
    }],
  });
  assert.deepEqual(gets.filter((path) => CHANGE_READS.has(path)), [VERSIONS, VERSION, DISCUSSIONS, MR_READ]);
});

test('a stored MR row at the model\'s head answers with no GitLab call within the cooldown; a fresh read revalidates the discussions and the MR, not the version (#1058)', async (t) => {
  const { base, gets } = await serve(t, [mrPage()], { rest: CHANGES });
  assert.equal((await changesOf(base))[0], 200);
  const after = gets.length;
  assert.equal((await changesOf(base))[0], 200);
  assert.equal(gets.length, after, 'within REFETCH_COOLDOWN_MS');
  assert.equal((await changesOf(base, '?fresh=1'))[0], 200);
  await until(async () => gets.slice(after).includes(MR_READ));
  assert.deepEqual(gets.slice(after), [DISCUSSIONS, MR_READ]);
});

test('an MR whose head moves while its changes are read is refetched and read once more; a second move is the 409 (#1058)', async (t) => {
  const shas = [MOVED];
  const once = await serve(t, [mrPage(), mrPage()], {
    rest: CHANGES, get: (path, fallback) => (path === MR_READ && shas.length > 0 ? Promise.resolve({ body: { sha: shas.shift() } }) : fallback(path)),
  });
  assert.equal((await changesOf(once.base))[0], 200);
  assert.equal(once.gets.filter((path) => path === VERSION).length, 2, 'the version read twice');
  const twice = await serve(t, [mrPage(), mrPage()], { rest: CHANGES, get: (path, fallback) => (path === MR_READ ? Promise.resolve({ body: { sha: MOVED } }) : fallback(path)) });
  assert.deepEqual(await changesOf(twice.base), [409, { error: 'o PR mudou durante a leitura, atualize' }]);
});

test('an MR version GitLab cut (overflow), or a diff past the 5 MB cap, is the 413 and stores nothing (#1058)', async (t) => {
  const overflow = await serve(t, [mrPage()], { rest: { ...CHANGES, [VERSION]: { ...VERSION_BODY, state: 'overflow' } } });
  assert.deepEqual(await changesOf(overflow.base), TOO_LARGE);
  const big = { ...ENTRY, diff: `@@ -1 +1 @@\n${'+x\n'.repeat(Math.ceil(DIFF_MAX_BYTES / 3) + 1)}` };
  const capped = await serve(t, [mrPage()], { rest: { ...CHANGES, [VERSION]: { ...VERSION_BODY, diffs: [big] } } });
  assert.deepEqual(await changesOf(capped.base), TOO_LARGE);
  const after = capped.gets.length;
  assert.deepEqual(await changesOf(capped.base), TOO_LARGE);
  assert.ok(capped.gets.slice(after).includes(VERSIONS), 'no row was stored: read again');
});

test('no GitLab account, or a read that got no answer, is the 503 "could not reach GitLab"; GitLab\'s own refusal is the 502 with its words (#1058)', async (t) => {
  const none = await serve(t, [mrPage()], { rest: CHANGES, account: false });
  assert.deepEqual(await changesOf(none.base), UNREACHABLE);
  const offline = await serve(t, [mrPage()], { rest: CHANGES, get: (path, fallback) => (path === VERSIONS ? Promise.reject(new TypeError('fetch failed')) : fallback(path)) });
  assert.deepEqual(await changesOf(offline.base), UNREACHABLE);
  const refused = await serve(t, [mrPage()], { rest: { ...CHANGES, [VERSIONS]: new GitlabHttpError(404) } });
  assert.deepEqual(await changesOf(refused.base), [502, { error: 'gitlab api: HTTP 404' }]);
});

test('a GitLab MR\'s changes drop the reviewed mark of a file whose diff changed, as a GitHub PR\'s (#1058)', async (t) => {
  const { base, review } = await serve(t, [mrPage()], { rest: CHANGES, review: { reviewed: [{ path: 'a.txt', hash: 'b'.repeat(64) }], drafts: [] } });
  assert.equal((await changesOf(base))[0], 200);
  await until(async () => review().reviewed.length === 0);
});
