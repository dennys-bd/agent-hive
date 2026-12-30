import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { createServer } from '../src/server.js';
import { APPROVAL_MINUTES_DEFAULT, type Config, DELETE_ACTIVITY_DEFAULTS, type Exec, MEMORY_CAP_DEFAULT, RATE_LIMIT_WAIT_DEFAULT, type SettingsBody, SHUTDOWN_IDLE_DEFAULT, SIGNALS_DEFAULTS } from '../src/types.js';
import { AUTH, bodyFlows, fakeFacts, fakeSourceFactory, fakeSpawn, GITHUB_ENTRY, STAGES, tempHive, withToplevel, workspacesAt } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

const run = promisify(execFile);
const BODY: Omit<SettingsBody, 'workspaces'> = {
  prefix: 'HIVE', auth: AUTH, sources: [GITHUB_ENTRY], flows: bodyFlows(STAGES),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} }, commands: [], commandSemaphores: [],
};

const send = async (url: string, body?: unknown): Promise<[number, Record<string, unknown>]> => {
  const res = await hiveFetch(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body) });
  return [res.status, await res.json() as Record<string, unknown>];
};
const configFile = (home: string): string => join(home, 'hive.config.json');
const saved = async (home: string): Promise<Config> => JSON.parse(await readFile(configFile(home), 'utf8')) as Config;

async function start(t: TestContext, { isConfigured = true, over = {} }: { isConfigured?: boolean; over?: Partial<SettingsBody> } = {}): Promise<{ url: string; home: string; parent: string }> {
  const { home, repo } = await tempHive(t);
  const parent = await realpath(await tempDir(t, 'new-parent-'));
  const gitconfig = join(await tempDir(t, 'new-gitconfig-'), 'gitconfig');
  await writeFile(gitconfig, '[user]\n\tname = Ana\n\temail = ana@example.com\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' };
  const exec: Exec = async (file, args) => (file === 'git' ? { stdout: (await run(file, args, { env, encoding: 'utf8' })).stdout } : { stdout: '' }); // no gh of the developer's
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, facts: fakeFacts().facts, exec: withToplevel(exec) });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  if (isConfigured) assert.equal((await send(`${base}/settings`, { ...BODY, ...over, workspaces: workspacesAt(await realpath(repo)) }))[0], 200);
  return { url: `${base}/new-workspace`, home, parent };
}

test('the check, the folder and the workspace, end to end: the config gets the entry with every key (#1400)', async (t) => {
  const { url, home, parent } = await start(t, { over: { baseBranch: 'develop' } });
  const query = new URLSearchParams({ name: 'api', parent, machine: 'local' });
  const path = join(parent, 'api');
  assert.deepEqual(await send(`${url}/check?${query}`), [200, { path, machine: 'local', isExistingFolder: false, problems: [] }]);
  assert.deepEqual(await readdir(parent), [], 'a check writes nothing');
  assert.deepEqual(await send(`${url}/folder`, { name: 'api', parent, machine: 'local' }), [200, { path, machine: 'local' }]);
  assert.deepEqual(await send(`${url}/workspace`, { name: 'api', path, machine: 'local' }), [200, { ok: true }]);
  const row = (await saved(home)).comb.workspaces[1];
  const { color, variables, copyDocuments, ...rest } = row;
  assert.deepEqual(rest, { name: 'api', path, machine: 'local', env: {}, nestedRepos: [], notNestedRepos: [], fork: false, memoryCap: MEMORY_CAP_DEFAULT, benchmarkPrIn: 'worktree', baseBranch: 'main' });
  assert.notEqual(color, (await saved(home)).comb.workspaces[0].color);
  assert.deepEqual([variables, typeof copyDocuments], [{}, 'boolean']);
});

test('step 2 again writes nothing, and a name taken since is refused (#1400)', async (t) => {
  const { url, home, parent } = await start(t);
  for (const name of ['api', 'web']) assert.equal((await send(`${url}/folder`, { name, parent }))[0], 200);
  const place = { name: 'api', path: join(parent, 'api'), machine: 'local' };
  assert.equal((await send(`${url}/workspace`, place))[0], 200);
  const compact = JSON.stringify(await saved(home)); // a save writes the file back indented
  await writeFile(configFile(home), compact);
  assert.deepEqual(await send(`${url}/workspace`, place), [200, { ok: true }]);
  assert.equal(await readFile(configFile(home), 'utf8'), compact);
  const [status, body] = await send(`${url}/workspace`, { ...place, path: join(parent, 'web') });
  assert.ok(status >= 400 && typeof body.error === 'string');
  assert.equal((await saved(home)).comb.workspaces.length, 2);
});

test('two creations saved at once both stay: each reads the config on the queue (#1400)', async (t) => {
  const { url, home, parent } = await start(t);
  for (const name of ['api', 'web']) await send(`${url}/folder`, { name, parent });
  const done = await Promise.all(['api', 'web'].map((name) => send(`${url}/workspace`, { name, path: join(parent, name), machine: 'local' })));
  assert.deepEqual(done.map(([status]) => status), [200, 200]);
  assert.deepEqual((await saved(home)).comb.workspaces.slice(1).map((w) => w.name).sort(), ['api', 'web']);
});

test('a refused folder is a 409 with its problems, a malformed request a 400, and setup mode a 409 (#1400)', async (t) => {
  const { url, parent } = await start(t);
  const [status, body] = await send(`${url}/folder`, { name: '-x', parent });
  assert.deepEqual([status, body.code, body.problems], [409, 'folder_refused', [{ code: 'name_format' }]]);
  assert.equal((await send(`${url}/folder`, { name: 'api' }))[0], 400);
  assert.equal((await send(`${url}/folder`, { name: 'api', parent, machine: 'mars' }))[0], 400);
  assert.equal((await send(`${url}/check?name=api`))[0], 400);
  assert.equal((await send(`${url}/check?name=api&parent=x&machine=mars`))[0], 400);
  assert.equal((await send(`${url}/workspace`, { name: 'a/b', path: parent, machine: 'local' }))[0], 400);
  const setup = await start(t, { isConfigured: false });
  assert.equal((await send(`${setup.url}/check?name=api&parent=${encodeURIComponent(parent)}`))[0], 409);
  assert.equal((await send(`${setup.url}/folder`, { name: 'api', parent }))[0], 409);
  assert.deepEqual(await readdir(setup.parent), []);
});
