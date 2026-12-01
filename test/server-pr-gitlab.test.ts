import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { initialState } from '../src/orchestrator.js';
import { createReadModelLoop } from '../src/read-model/loop.js';
import { type PrRouteDeps, registerPrRoutes } from '../src/server-pr.js';
import type { RepoReadModel } from '../src/server-repos.js';
import type { CombConfig, Exec, PrData, Workspace } from '../src/types.js';
import { fakeMachine } from './fake-machine.js';
import { closesPath, fakeGitlab, type GitlabCall, GL_PROJECT_PATH, GL_SETTINGS, GL_SOURCE, mrDetailNode, mrPageAnswer, NOW, T2, tempModel } from './read-model/fixtures.js';

// acme/platform/app on gitlab.com, the lab workspace's origin, read under ana's account through a real loop and a fake GitLab
const workspace = (name: string): Workspace => ({ name, path: `/code/${name}`, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' });
const COMB: CombConfig = { prefix: 'HIVE', workspaces: [workspace('lab')], sources: [], flows: [], commands: [], hiveSource: true, createIn: 'lab' };
const exec: Exec = async () => ({ stdout: 'https://gitlab.com/acme/platform/app.git\n' });
const PAGE = '/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/7';
const REST: Record<string, unknown> = { [GL_PROJECT_PATH]: GL_SETTINGS, [closesPath(7)]: [] };
const NOT_READ = [409, { error: 'GitLab issues and PR pages are not read yet' }];
const quiet = { error: (): void => undefined, warn: (): void => undefined, debug: (): void => undefined, info: (): void => undefined };

async function serve(t: TestContext, answers: unknown[]): Promise<{ base: string; calls: GitlabCall[] }> {
  const db = await tempModel(t);
  const { api, calls } = fakeGitlab(answers, REST);
  const loop = createReadModelLoop({
    db, access: async () => undefined, repositories: async () => [], gitlabRepositories: async () => [], jiraSources: async () => [],
    notify: () => undefined, log: quiet, now: NOW, reportRetry: async () => undefined, gitlab: { access: async () => ({ source: GL_SOURCE, api }) },
  });
  t.after(() => loop.stop());
  const readModel: RepoReadModel = {
    db, source: async (ref) => (ref.host === 'github.com' ? undefined : GL_SOURCE), refetch: loop.refetch, refetchGitlab: loop.refetchGitlab, notify: () => undefined,
  };
  const deps = {
    requireLive: () => ({ state: initialState(0), runtime: { config: { comb: COMB, gitlabHosts: [] } } }), machineFor: () => fakeMachine({ exec }), log: quiet, readModel,
  } as unknown as PrRouteDeps;
  const app = express();
  registerPrRoutes(app, deps);
  const server = app.listen(0);
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

async function get(url: string): Promise<[number, unknown]> {
  const res = await fetch(url);
  return [res.status, await res.json()];
}

test('GET an MR\'s page answers its PrData from GitLab with no checks on its host\'s link; …/checks answers none; a second open within the cooldown reads the model only (#1056)', async (t) => {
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

test('an MR GitLab does not have is the 404 and a failed read the 503; …/changes, the review file and its writes stay the 409 on GitLab (#1056)', async (t) => {
  const { base } = await serve(t, [mrPageAnswer(null), new Error('gitlab api: HTTP 502')]);
  assert.deepEqual(await get(`${base}/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/9`), [404, { error: 'PR não encontrado' }]);
  assert.deepEqual(await get(`${base}/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/10`), [503, { error: 'could not reach GitLab' }]);
  assert.deepEqual(await get(`${base}${PAGE}/checks`), [404, { error: 'PR não encontrado' }], 'checks answer from the model alone');
  assert.deepEqual(await get(`${base}${PAGE}/changes`), NOT_READ);
  assert.deepEqual(await get(`${base}${PAGE}/review`), NOT_READ);
  const res = await fetch(`${base}${PAGE}/reviewed`, { method: 'POST' });
  assert.deepEqual([res.status, await res.json()], NOT_READ);
});
