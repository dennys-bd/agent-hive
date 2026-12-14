import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type SourceFactory } from '../src/server.js';
import { createGithubAccount } from '../src/github-account.js';
import type { GhToken } from '../src/github-token.js';
import type { Exec, SettingsBody } from '../src/types.js';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../src/types.js';
import { bodyFlows, AUTH, GITHUB_ENTRY, STAGES, fakeSourceFactory, fakeSpawn, workspacesAt, tempHive, withToplevel } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { join } from 'node:path';
import { openReadModel, READ_MODEL_FILE } from '../src/read-model/db.js';
import { NO_GQL, NO_REST, REPO, REPO_ROW } from './read-model/fixtures.js';
import type { ReadAccess } from '../src/read-model/access.js';
import type { ItemStore } from '../src/read-model/items.js';
import { tempDir } from './temp-dir.js';

// #181: the daemon hands the read model, and the login the sync reads with, to the repository routes
const BODY: Omit<SettingsBody, 'workspaces'> = {
  prefix: 'HIVE', auth: AUTH, sources: [GITHUB_ENTRY], flows: bodyFlows(STAGES),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true,
  defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} }, commands: [], commandSemaphores: [],
};
const postJson = (url: string, body: unknown): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body) });

// gh's login is bia (its hosts.yml, #503) and every workspace's origin is acme/hive
const exec: Exec = async (file, args) => {
  if (args.includes('--show-toplevel')) return { stdout: '' }; // the save's workspace check (#932): withToplevel answers the folder
  return { stdout: file === 'gh' ? 'bia\n' : `git@github.com:${REPO}.git\n` };
};
const ghToken: GhToken = { login: async () => 'bia', token: async () => { throw new Error('no token in this test'); }, invalidate: () => undefined };
const githubAccount = () => createGithubAccount({ machine: ghToken }); // one per server: use() is that server's

test('GET /repositories answers from the read model as the login gh names, with no GraphQL call (#181)', async (t: TestContext) => {
  const { db } = await openReadModel(join(await tempDir(t, 'read-model-'), READ_MODEL_FILE)); // the server's close() closes it
  db.setRepo(REPO_ROW);
  const { home, repo } = await tempHive(t);
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, exec: withToplevel(exec), readModel: db, githubAccount: githubAccount() });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  assert.equal((await postJson(`${base}/settings`, { workspaces: workspacesAt(repo), ...BODY })).status, 200);
  const res = await hiveFetch(`${base}/repositories`, { headers: { 'x-hive-ui': '1' } });
  const body = (await res.json()) as { repository: string; syncedAt: string | null }[];
  assert.equal(res.status, 200);
  assert.deepEqual(body.map((summary) => summary.repository), [REPO]);
});

test('a Settings save builds the GitHub adapters with the item store: the daemon\'s model, rows under the login gh names (#190)', async (t: TestContext) => {
  const { db } = await openReadModel(join(await tempDir(t, 'read-model-'), READ_MODEL_FILE)); // the server's close() closes it
  const { home, repo } = await tempHive(t);
  const fake = fakeSourceFactory();
  const stores: (ItemStore | undefined)[] = [];
  const sourceFactory: SourceFactory = (spec, items) => {
    stores.push(items);
    return fake.factory(spec);
  };
  const server = createServer({ secret: SECRET, home, sourceFactory, launchPty: fakeSpawn().spawn, exec: withToplevel(exec), readModel: db, githubAccount: githubAccount() });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  assert.equal((await postJson(`${base}/settings`, { workspaces: workspacesAt(repo), ...BODY })).status, 200);
  assert.equal(stores[0]?.db, db);
  assert.equal(await stores[0]?.source(), 'github:github.com:bia');
});

test('the item store and HiveServer.refetchIssue refetch through the read loop; without a read model the server answers skipped (#567)', async (t: TestContext) => {
  const { db } = await openReadModel(join(await tempDir(t, 'read-model-'), READ_MODEL_FILE)); // the server's close() closes it
  const { home, repo } = await tempHive(t);
  const fake = fakeSourceFactory();
  const stores: (ItemStore | undefined)[] = [];
  const sourceFactory: SourceFactory = (spec, items) => {
    stores.push(items);
    return fake.factory(spec);
  };
  // Every read GitHub would answer fails, so the loop's refetch answers failed: only the loop says that, never a store of its own
  const failing: ReadAccess = { source: 'github:github.com:bia', rest: NO_REST, gql: NO_GQL };
  const server = createServer({ secret: SECRET, home, sourceFactory, launchPty: fakeSpawn().spawn, exec: withToplevel(exec), readModel: db, githubAccount: githubAccount(), readAccess: async () => failing });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  assert.equal((await postJson(`${base}/settings`, { workspaces: workspacesAt(repo), ...BODY })).status, 200);
  assert.equal(await stores[0]?.refetch(REPO, 12), 'failed');
  assert.equal(await server.refetchIssue(REPO, 13), 'failed', 'another number: the cooldown answers skipped for 12');

  const bare = createServer({ secret: SECRET, home: (await tempHive(t)).home, sourceFactory: fake.factory, launchPty: fakeSpawn().spawn, exec: withToplevel(exec), githubAccount: githubAccount() });
  t.after(() => bare.close());
  assert.equal(await bare.refetchIssue(REPO, 12), 'skipped');
});
