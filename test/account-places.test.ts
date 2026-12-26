// The two adds and their routes over a Windows with one running distro (#1335): the server hands accountPlaces its own process.platform, so
// the win32 pick is driven here, on every lane.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';
import { accountPlaces } from '../src/account-places.js';
import { agentMachine, type Wanted } from '../src/agent-machine.js';
import { createClaudeAdd } from '../src/claude-account.js';
import { readCredentials, saveClaudeCredential, saveGithubCredential } from '../src/credentials.js';
import { createDetected, type DetectedLists } from '../src/detected.js';
import { createGithubAccount } from '../src/github-account.js';
import { createGithubAdd } from '../src/github-login-gh.js';
import { createMachines } from '../src/machines.js';
import { registerClaudeAccountRoutes } from '../src/server-claude-accounts.js';
import { registerGithubAccountRoutes } from '../src/server-github-accounts.js';
import { AGENT_IDS } from '../src/types.js';
import { FakeGh, loginDistro, type LoginDistro } from './fake-login-distro.js';
import { fakeMachine } from './fake-machine.js';
import { fakeLog, type FakePty, fakePtys } from './fakes.js';
import { tempDir } from './temp-dir.js';

const CLAUDE_TOKEN = `sk-ant-oat01-${'x'.repeat(95)}`;
const GH_TOKEN = `fake-gh-${randomUUID()}`;
const LINK = 'https://claude.test/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcallback';
const CLAUDE = '/settings/accounts/claude';
const GITHUB_ADD = '/settings/github/add';

const listsOf = (has: readonly Wanted[]): DetectedLists =>
  ({ agents: AGENT_IDS.map((agent) => ({ agent, available: has.includes(agent) })), tools: [{ tool: 'gh', available: has.includes('gh') }] });

interface Over { atBoot?: Wanted[]; now?: Wanted[]; distro?: Wanted[] }
interface Rig { base: string; env: NodeJS.ProcessEnv; distro: LoginDistro; ptys: FakePty[]; localGh: string[]; listings: string[][]; lines: string[] }

// atBoot: what this computer's detection found first; now: what it finds when it runs again
async function rig(t: TestContext, { atBoot = [], now = atBoot, distro: has = ['claude', 'gh'] }: Over = {}): Promise<Rig> {
  const home = await tempDir(t, 'places-');
  const env = { XDG_CONFIG_HOME: home };
  const distro = loginDistro(has);
  const listings: string[][] = [];
  const localGh: string[] = [];
  const { log, lines } = fakeLog();
  const { spawnPty, ptys } = fakePtys();
  const wsl = {
    command: ['wsl.exe'], env: {},
    run: async (_file: string, args: string[]) => { listings.push(args); return { stdout: Buffer.from('Ubuntu\r\n', 'utf16le'), stderr: Buffer.alloc(0) }; },
  };
  const detected = createDetected(async () => listsOf(now), listsOf(atBoot));
  const machines = createMachines({ local: fakeMachine(), platform: 'win32', wsl: () => distro.machine });
  const places = accountPlaces({
    detected, wsl, log, isStopped: async () => false,
    pick: (wanted) => agentMachine({ machines, platform: 'win32', wsl, detected, workspaces: () => [] }, wanted),
    local: {
      claude: { spawnPty, command: () => 'claude-here', env: () => ({ KEEP: 'kept' }), cwd: home },
      gh: {
        spawn: (file) => { localGh.push(file); return new FakeGh() as unknown as ChildProcess; }, exec: async () => ({ stdout: '' }), env: () => ({}),
        platform: 'darwin', home, fs: { mkdir, rm },
      },
    },
  });
  const claudeAdd = createClaudeAdd({ place: places.claude, save: (name, cred) => saveClaudeCredential(name, cred, env), log });
  const githubAdd = createGithubAdd({ place: places.gh, store: async (token) => { await saveGithubCredential('octo', { token }, env); return 'octo'; }, log });
  t.after(async () => { claudeAdd.close(); await githubAdd.close(); });
  const app = express();
  app.use(express.json());
  const queueSave = (save: () => Promise<void>): Promise<void> => save();
  const machine = { login: async () => '', token: async () => '', invalidate: () => undefined };
  registerClaudeAccountRoutes(app, { add: claudeAdd, credentialsEnv: env, savedAccounts: () => undefined, queueSave, log });
  registerGithubAccountRoutes(app, { account: createGithubAccount({ machine, env }), accounts: () => undefined, log, env, queueSave, add: githubAdd });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, env, distro, ptys, localGh, listings, lines };
}

const get = async (r: Rig, path: string): Promise<Record<string, unknown>> => (await (await fetch(`${r.base}${path}`)).json()) as Record<string, unknown>;
const post = (r: Rig, path: string, body: unknown = {}): Promise<Response> =>
  fetch(`${r.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, what);
    await sleep(10);
  }
}
const settled = (r: Rig, path: string): Promise<void> => until(async () => (await get(r, path)).state !== 'pending', 'the add never ended');

test('with claude only in a distro the login runs there, the card gets the link it handed over, and the account is stored and listed (#1335)', async (t) => {
  const r = await rig(t);
  const started = await post(r, `${CLAUDE}/add`, { name: 'work' });
  assert.deepEqual([started.status, await started.json()], [202, { state: 'pending', name: 'work' }]);
  await until(() => r.ptys.length === 1, 'claude never started');
  const [pty] = r.ptys;
  assert.deepEqual([pty.file, pty.args.slice(0, 3), pty.options.env.KEEP], ['wsl.exe', ['-d', 'Ubuntu', '--exec'], 'kept']);
  r.distro.files.set(`${pty.options.env.BROWSER}.url`, LINK);
  await until(async () => (await get(r, `${CLAUDE}/add`)).url === LINK, 'the link never reached the status');
  pty.emit(`${CLAUDE_TOKEN}\r\n`);
  await settled(r, `${CLAUDE}/add`);
  assert.deepEqual(await get(r, `${CLAUDE}/add`), { state: 'connected', name: 'work' });
  assert.deepEqual(await get(r, CLAUDE), { names: ['work'] });
  assert.deepEqual((await readCredentials(r.env)).claude, { work: { token: CLAUDE_TOKEN } });
  await until(() => r.distro.files.size === 0 && r.distro.modes.size === 0, 'its folder stayed in the distro');
  for (const text of [...r.lines, ...pty.args]) assert.ok(!text.includes(CLAUDE_TOKEN) && !text.includes(LINK), text);
});

test('with gh only in a distro the login runs there, and the account is stored and listed (#1335)', async (t) => {
  const r = await rig(t);
  assert.equal((await post(r, GITHUB_ADD)).status, 202);
  await until(() => r.distro.processes.length === 1, 'gh never started');
  const [{ child, args, options }] = r.distro.processes;
  child.stderr.write('! First copy your one-time code: AB12-CD34\nOpen this URL to continue in your web browser: https://github.com/login/device\n');
  await until(async () => (await get(r, GITHUB_ADD)).url !== undefined, 'the code never reached the status');
  assert.deepEqual(await get(r, GITHUB_ADD), { state: 'pending', code: 'AB12-CD34', url: 'https://github.com/login/device' });
  r.distro.files.set(`${options.env.GH_CONFIG_DIR}/hosts.yml`, GH_TOKEN);
  child.emit('exit', 0, null);
  await settled(r, GITHUB_ADD);
  assert.deepEqual(await get(r, GITHUB_ADD), { state: 'connected', login: 'octo' });
  assert.deepEqual((await get(r, '/settings/github/accounts')).logins, ['octo']);
  assert.deepEqual((await readCredentials(r.env)).github, { octo: { token: GH_TOKEN } });
  await until(() => r.distro.files.size === 0 && r.distro.modes.size === 0, 'its folder stayed in the distro');
  const argvs = [...args, ...r.distro.execs.flatMap((e) => e.args)];
  for (const text of [...r.lines, ...argvs]) assert.ok(!text.includes(GH_TOKEN), text);
});

test('with both tools on this computer both logins run here and no wsl.exe runs (#1335)', async (t) => {
  const r = await rig(t, { atBoot: ['claude', 'gh'] });
  await post(r, `${CLAUDE}/add`, { name: 'work' });
  await post(r, GITHUB_ADD);
  await until(() => r.ptys.length === 1 && r.localGh.length === 1, 'a login never started');
  assert.deepEqual([r.ptys[0].file, r.localGh, r.listings, r.distro.calls], ['claude-here', ['gh'], [], []]);
});

test('a tool installed here since the boot is found before any distro is asked (#1335)', async (t) => {
  const r = await rig(t, { now: ['claude', 'gh'] });
  await post(r, `${CLAUDE}/add`, { name: 'work' });
  await post(r, GITHUB_ADD);
  await until(() => r.ptys.length === 1 && r.localGh.length === 1, 'a login never started');
  assert.deepEqual([r.ptys[0].file, r.listings], ['claude-here', []]);
});

test('with a tool on no machine the add ends as missing, the machines asked are in the log and nothing starts (#1335)', async (t) => {
  const r = await rig(t, { distro: [] });
  await post(r, `${CLAUDE}/add`, { name: 'work' });
  await post(r, GITHUB_ADD);
  await settled(r, `${CLAUDE}/add`);
  await settled(r, GITHUB_ADD);
  assert.deepEqual(await get(r, `${CLAUDE}/add`), { state: 'failed', name: 'work', reason: 'missing' });
  assert.deepEqual(await get(r, GITHUB_ADD), { state: 'failed', reason: 'missing' });
  assert.deepEqual([r.ptys, r.localGh, r.distro.processes], [[], [], []]);
  for (const tool of ['claude', 'gh']) assert.ok(r.lines.includes(`WARN account add: no ${tool} on local, wsl:Ubuntu`), r.lines.join('\n'));
});
