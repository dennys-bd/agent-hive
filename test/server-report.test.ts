import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { writeCredentials } from '../src/credentials.js';
import { LOG_FILE } from '../src/log.js';
import { initialState } from '../src/orchestrator.js';
import type { ReportName } from '../src/report-mask.js';
import { accountNames, appVersion, liveNames, macosVersion, osLabel, registerReportRoutes, type ReportRouteDeps } from '../src/server-report.js';
import type { CombConfig, Credentials, Exec, State } from '../src/types.js';
import { fakeMachine } from './fake-machine.js';
import { neverLeaves } from './fixtures/never-leaves.js';
import { fakeLog, GITHUB_ENTRY, workspacesAt } from './fakes.js';
import { tempDir } from './temp-dir.js';

const workspace = (value: string): ReportName => ({ kind: 'workspace', key: value, value });
const NAMES: ReportName[] = [workspace('acme-app'), workspace('board')];
const token = (): string => `test-${randomUUID()}`; // built at runtime: no token in a fixture

interface Harness { home: string; lines: string[]; post(body: unknown): Promise<[number, unknown]> }

// The route alone on express over a temp home; deps fixed unless overridden
async function routes(t: TestContext, overrides: Partial<ReportRouteDeps> = {}): Promise<Harness> {
  const home = await tempDir(t, 'report-');
  const { log, lines } = fakeLog();
  const app = express();
  app.use(express.json());
  registerReportRoutes(app, {
    home, log, version: async () => '0.1.0', os: () => 'macOS 15.1 · arm64', names: async () => NAMES, platform: 'linux', userHome: '/home/ana', ...overrides,
  });
  const server = app.listen(0, '127.0.0.1'); // the host the test calls: a wildcard bind can share its port with another test's server on macOS
  await once(server, 'listening'); // with a host, the bind is async and address() is null until then
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/report`;
  const post = async (body: unknown): Promise<[number, unknown]> => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  return { home, lines, post };
}

test('POST /report answers the version, the OS and the last 200 lines of hive.log, paths and names masked; no error without one (#736)', async (t) => {
  const h = await routes(t);
  const written = Array.from({ length: 250 }, (_, i) => `INFO line ${i} acme-app in /home/ana/code/x`);
  await writeFile(join(h.home, LOG_FILE), `${written.join('\n')}\n`);
  const [status, body] = await h.post({});
  assert.equal(status, 200);
  const answer = body as { version: string; os: string; log: string; error?: string };
  assert.equal(answer.version, '0.1.0');
  assert.equal(answer.os, 'macOS 15.1 · arm64');
  assert.equal(answer.error, undefined);
  const lines = answer.log.split('\n');
  assert.equal(lines.length, 200);
  assert.equal(lines[0], 'INFO line 50 <workspace-1> in <path>');
  assert.equal(lines.at(-1), 'INFO line 249 <workspace-1> in <path>');
  assert.doesNotMatch(answer.log, /\/home\/ana|acme-app/);
});

test('the toast\'s error text is masked with the log\'s alias table, before it: a name keeps one alias in both (#736, decision 4)', async (t) => {
  const h = await routes(t);
  await writeFile(join(h.home, LOG_FILE), 'INFO board:3 in acme-app\n');
  const [status, body] = await h.post({ error: 'Could not start the session\nspawn claude ENOENT in acme-app at /home/ana/code/acme-app/x' });
  assert.equal(status, 200);
  assert.deepEqual(body, {
    version: '0.1.0', os: 'macOS 15.1 · arm64', log: 'INFO <workspace-2>:3 in <workspace-1>',
    error: 'Could not start the session\nspawn claude ENOENT in <workspace-1> at <path>',
  });
});

test('nothing of what never leaves is in the report: names, paths and tokens (#761)', async (t) => {
  const secrets = neverLeaves();
  const named = (kind: ReportName['kind'], value: string): ReportName => ({ kind, key: value, value });
  const h = await routes(t, { names: async () => [named('repo', secrets.repository), named('task', secrets.branch), named('task', secrets.title)] });
  const text = `failed on ${Object.values(secrets).join(' ; ')}`;
  await writeFile(join(h.home, LOG_FILE), `WARN ${text}\n`);
  const [status, body] = await h.post({ error: text });
  assert.equal(status, 200);
  for (const [kind, secret] of Object.entries(secrets)) assert.ok(!JSON.stringify(body).includes(secret), kind);
  assert.match((body as { log: string }).log, /<token>/);
});

test('POST /report with no hive.log answers an empty log; an error that is not a string is a 400 (#736)', async (t) => {
  const h = await routes(t);
  assert.deepEqual(await h.post({}), [200, { version: '0.1.0', os: 'macOS 15.1 · arm64', log: '' }]);
  assert.deepEqual(await h.post({ error: 42 }), [400, { error: 'error must be a string' }]);
});

test('a failure to gather the names is a 500 with the error in hive.log, never an unmasked log or error (#736)', async (t) => {
  const h = await routes(t, { names: async () => { throw new Error('git failed'); } });
  await writeFile(join(h.home, LOG_FILE), 'INFO acme-app ready\n');
  assert.deepEqual(await h.post({ error: 'failed in acme-app' }), [500, { error: 'report not built' }]);
  assert.ok(h.lines.includes('ERROR POST /report: git failed'), h.lines.join('\n'));
});

test('macosVersion maps the Darwin major of os.release(): 20–24 to macOS 11–15, 25 to 26, later majors to major + 1; none before 20 (#736, decision 4a)', () => {
  assert.equal(macosVersion('20.6.0'), '11.6');
  assert.equal(macosVersion('24.1.0'), '15.1');
  assert.equal(macosVersion('25.2.0'), '26.2');
  assert.equal(macosVersion('26.0.0'), '27.0');
  assert.equal(macosVersion('19.6.0'), undefined);
  assert.equal(macosVersion('unknown'), undefined);
});

test('osLabel: macOS its product version, an unmapped Darwin its kernel release, Linux and Windows the release (#736, decision 4a)', () => {
  assert.equal(osLabel({ platform: 'darwin', release: '25.2.0', arch: 'arm64' }), 'macOS 26.2 · arm64');
  assert.equal(osLabel({ platform: 'darwin', release: '19.6.0', arch: 'x64' }), 'Darwin 19.6.0 · x64');
  assert.equal(osLabel({ platform: 'linux', release: '6.8.0-45-generic', arch: 'x64' }), 'Linux 6.8.0-45-generic · x64');
  assert.equal(osLabel({ platform: 'win32', release: '10.0.22631', arch: 'x64' }), 'Windows 10.0.22631 · x64');
  assert.equal(osLabel({ platform: 'freebsd', release: '14.1', arch: 'x64' }), 'freebsd 14.1 · x64');
});

test('appVersion is package.json\'s version (#736)', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
  assert.equal(await appVersion(), manifest.version);
});

const CREDENTIALS: Credentials = {
  github: { 'ana-gh': { token: token() } },
  claude: { 'work-max': { token: token() } },
  gitlab: { 'gitlab.com': { token: token(), username: 'ana.gl' } },
  jira: { 'acme.atlassian.net': { email: 'ana@example.com', token: token(), accountId: 'acc-1', displayName: 'Ana Lima' } },
  clickup: { '9000000001': { token: token(), userId: '81000001', name: 'Ana Click', teamName: 'Acme' } },
};

test('accountNames: GitHub logins, Claude account names, GitLab usernames, a Jira site\'s email and display name, ClickUp names; never a token (#736, #1242)', () => {
  assert.deepEqual(accountNames(CREDENTIALS), ['ana-gh', 'work-max', 'ana.gl', 'ana@example.com', 'Ana Lima', 'Ana Click']);
  assert.deepEqual(accountNames({}), []);
});

const COMB: CombConfig = { prefix: 'HIVE', workspaces: workspacesAt('/code/hive'), sources: [GITHUB_ENTRY], flows: [], commands: [], hiveSource: true, createIn: 'hive' };
const exec: Exec = async (_file, args) => ({ stdout: args.includes('get-url') ? 'git@github.com:acme/widgets.git\n' : '' });
const STATE: State = {
  ...initialState(0),
  tasks: [{ item: { itemId: 'board:12', id: '12', title: 'Fix login', body: '', url: '', source: 'board' }, boardColumn: 'Ready', auto: true }],
  activities: [{ id: 'A1', kind: 'task', workspace: 'hive', slug: '12-fix-login', branch: 'hive/12-fix-login' }],
  activityRecords: [{ id: 'A1', taskIds: ['board:12'], slug: '12-fix-login', sessions: [] }],
};

test('liveNames: the comb\'s, the state\'s, the repositories\', the accounts\', the service hosts\' and the machine\'s names; the stored GitLab accounts\' hosts too; in setup mode no comb, state, repository or saved GitLab host (#736)', async (t) => {
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'report-names-') };
  await writeCredentials(CREDENTIALS, env);
  const base = { machineFor: () => fakeMachine({ exec }), credentialsEnv: env, ghLogins: async () => ['ana-machine', 'ana-distro', 'ana-machine'], machine: () => ({ user: 'ana', machines: ['ana-mbp.local', 'ana-mbp'] }) };
  const of = (names: ReportName[], kind: ReportName['kind']): string[] => names.filter((n) => n.kind === kind).map((n) => n.value);
  const live = await liveNames({ ...base, live: () => ({ config: { comb: COMB, gitlabHosts: ['git.example.com'] }, state: STATE }) });
  assert.deepEqual(of(live, 'account'), ['ana-gh', 'work-max', 'ana.gl', 'ana@example.com', 'Ana Lima', 'Ana Click', 'ana-machine', 'ana-distro', 'acme']);
  assert.deepEqual(of(live, 'repo'), ['acme/widgets']);
  assert.deepEqual(of(live, 'host'), ['git.example.com', 'gitlab.com', 'acme.atlassian.net']);
  assert.deepEqual(of(live, 'workspace'), ['hive', 'board']);
  assert.deepEqual(of(live, 'task'), ['Fix login', '12-fix-login', '12-fix-login', 'hive/12-fix-login']);
  assert.deepEqual([...of(live, 'user'), ...of(live, 'machine')], ['ana', 'ana-mbp.local', 'ana-mbp']);
  const setup = await liveNames({ ...base, live: () => undefined });
  assert.deepEqual(of(setup, 'workspace'), []);
  assert.deepEqual(of(setup, 'repo'), []);
  assert.deepEqual(of(setup, 'host'), ['gitlab.com', 'acme.atlassian.net']);
  assert.deepEqual(of(setup, 'account'), ['ana-gh', 'work-max', 'ana.gl', 'ana@example.com', 'Ana Lima', 'Ana Click', 'ana-machine', 'ana-distro']);
});
