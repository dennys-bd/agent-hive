import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { localActivityId } from '../src/activities.js';
import { AccountError } from '../src/account-env.js';
import type { AccountCtx } from '../src/agents/runner.js';
import { runners } from '../src/agents/registry.js';
import { copilotAccountEnv } from '../src/agents/copilot-account.js';
import { writeCredentials } from '../src/credentials.js';
import type { RecordInput } from '../src/facts.js';
import { createGithubAccount } from '../src/github-account.js';
import type { GhToken } from '../src/github-token.js';
import type { Exec, LaunchPty, OpenResult } from '../src/types.js';
import { createServer, type HiveServer, type ServerDeps } from '../src/server.js';
import { LOGGED_OUT } from './fixtures/accounts.js';
import { fakeMachine, fakeWsl, wslMachines } from './fake-machine.js';
import { AUTH, GITHUB_ENTRY, STAGES, WORKSPACE, fakeFacts, fakeLog, fakeSourceFactory, fakeSpawn, type FakeWorker, tempHive, workspacesAt, withToplevel } from './fakes.js';
import { settingsBody } from './review-server.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// The run env seam end to end (#953): the routes, the reducer and the pool's launches, with the runner's accountEnv faked
const TASK = 'board:I1'; // the fake source's task
const FAKE_TOKEN = 'not-a-real-token-953'; // what the temp credential store holds; never in a log line

const postJson = (url: string, body?: unknown): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body ?? {}) });

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i += 1) await sleep(5);
  assert.ok(check(), 'condition not met in time');
}

interface Hive { base: string; server: HiveServer; workers: FakeWorker[]; lines: string[]; records: RecordInput[] }

const GH_TEST = 'gho_test'; // the stored GitHub login's placeholder token (#961)
const GL_TEST = `glpat-test-${randomUUID()}`; // the stored GitLab account's token (#1049), built at runtime: never in a log line
// #1049: git answers the workspace's origin with `remote`; every other command what the default exec answers
const originAt = (remote: string): Exec => withToplevel(async (file, args) => ({ stdout: file === 'git' && args.includes('get-url') ? `${remote}\n` : '' }));

// What a test that brings its own machines builds them from: the Hive's home, its recording launch and its credential store's env
interface Made { home: string; spawn: LaunchPty; credentialsEnv: NodeJS.ProcessEnv }
type Extra = Partial<ServerDeps> | ((made: Made) => Partial<ServerDeps>);

// A Hive whose one workspace has `env`, a credential store holding a Claude token and the GitHub login octo, every log line and fact kept.
// `settings`: extra members of the saved body (accounts, #961)
async function start(t: TestContext, env: Record<string, string> = {}, extra: Extra = {}, settings: Record<string, unknown> = {}): Promise<Hive> {
  const { home, repo } = await tempHive(t);
  const { spawn, workers } = fakeSpawn();
  const { log, lines } = fakeLog();
  const { facts, records } = fakeFacts();
  const credentialsEnv = { XDG_CONFIG_HOME: await tempDir(t, 'cred-') };
  await writeCredentials({ claude: { work: { token: FAKE_TOKEN } }, github: { octo: { token: GH_TEST } }, gitlab: { 'gitlab.com': { token: GL_TEST, username: 'ana' } } }, credentialsEnv);
  const server = createServer({
    secret: SECRET, home, log, facts, credentialsEnv, githubLogin: { env: credentialsEnv }, sourceFactory: fakeSourceFactory().factory, launchPty: spawn,
    exec: withToplevel(async () => ({ stdout: '' })), ...(typeof extra === 'function' ? extra({ home, spawn, credentialsEnv }) : extra),
  });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const body = { ...settingsBody(repo, STAGES), auth: AUTH, sources: [GITHUB_ENTRY], workspaces: workspacesAt(repo).map((w) => ({ ...w, env })), ...settings };
  assert.equal((await postJson(`${base}/settings`, body)).status, 200);
  await server.poll();
  return { base, server, workers, lines, records };
}

// The fake runner's refusal: it reads the store, so the token is in the process, and refuses with a message that never holds it
function refuseClaude(t: TestContext): void {
  t.mock.method(runners.claude, 'accountEnv', async (ctx: AccountCtx) => {
    await ctx.credentials();
    throw new AccountError('claude', 'missing', `no token ${FAKE_TOKEN}`); // a reason that leaks, to prove it never leaves (#953)
  });
}
const noToken = (lines: readonly string[]): boolean => lines.every((line) => !line.includes(FAKE_TOKEN));
const REFUSAL = 'account claude missing'; // the code line only: the reason never leaves the process

test('a stage run\'s env carries the runner\'s account env under the workspace\'s, which wins a shared name (#953)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: { X: '1', Y: 'account' } }));
  const { base, workers } = await start(t, { Y: 'workspace' });
  assert.deepEqual(await (await postJson(`${base}/tasks/${TASK}/start`, { base: null })).json(), { ok: true });
  await waitFor(() => workers.length === 1);
  assert.deepEqual([workers[0]?.launch.env?.X, workers[0]?.launch.env?.Y], ['1', 'workspace']);
});

test('a session\'s env carries the account env too (#953)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: { X: '1' } }));
  const { base, workers } = await start(t);
  assert.equal((await postJson(`${base}/tasks/${TASK}/open`, { kind: 'claude' })).status, 200);
  await waitFor(() => workers.length === 1);
  assert.equal(workers[0]?.launch.env?.X, '1');
});

test('a refused account on a task start is a spawn failure with its code: no pty, the reason in hive.log, never the token (#953)', async (t) => {
  refuseClaude(t);
  const { base, server, workers, lines, records } = await start(t);
  await postJson(`${base}/tasks/${TASK}/start`, { base: null });
  const codes = (): string[] => records.flatMap((r) => (r.event === 'run.spawn_failed' ? [r.code] : []));
  await waitFor(() => codes().length === 1);
  assert.deepEqual([codes(), workers.length], [['account_claude_missing'], 0]);
  assert.ok(lines.some((line) => line.includes(`spawnFailed pty=`) && line.endsWith(REFUSAL)), 'the spawnFailed line');
  assert.ok(noToken(lines));
  assert.ok(!JSON.stringify(server.getState()).includes(FAKE_TOKEN), 'state holds no reason');
});

test('a refused account on a session fails its start: no pty, the reason in the bar and hive.log, never the token (#953)', async (t) => {
  refuseClaude(t);
  const { base, server, workers, lines } = await start(t);
  await postJson(`${base}/tasks/${TASK}/open`, { kind: 'claude' });
  await waitFor(() => server.getState()?.error === REFUSAL);
  assert.equal(workers.length, 0);
  assert.ok(lines.some((line) => line.includes(REFUSAL)));
  assert.ok(noToken(lines));
});

test('a terminal\'s launch goes through the seam: a refusal there leaves no pty and the reason in the bar (#953)', async (t) => {
  const refuse = async (): Promise<never> => { throw new AccountError('github', 'missing'); };
  const { base, server, workers } = await start(t, {}, { accountEnv: refuse });
  await postJson(`${base}/tasks/${TASK}/open`, { kind: 'terminal' });
  await waitFor(() => server.getState()?.error === 'account github missing');
  assert.deepEqual([workers.length, server.getState()?.terminals.length], [0, 0]);
});

const STATUS = { rate_limits: { five_hour: { used_percentage: 23.4, resets_at: 1759744800 }, seven_day: { used_percentage: 41, resets_at: 1760263200 } } };
const postStatus = (base: string, ptyId: string): Promise<Response> =>
  hiveFetch(`${base}/hooks/status`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-pty': ptyId }, body: JSON.stringify(STATUS) });
const rateLines = (lines: readonly string[]): string[] => lines.filter((line) => line.includes('rateLimits agent='));

test('a worker\'s status line dispatches rateLimits with the account its run resolved; an unknown pty and the run after its exit carry none (#953)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: {}, account: 'work' }));
  const { base, server, workers, lines } = await start(t);
  await postJson(`${base}/tasks/${TASK}/open`, { kind: 'claude' });
  await waitFor(() => workers.length === 1);
  const ptyId = workers[0]?.launch.ptyId ?? '';
  await postStatus(base, ptyId);
  await postStatus(base, 'ghost');
  await server.dispatch({ type: 'exit', ptyId });
  await postStatus(base, ptyId);
  await waitFor(() => rateLines(lines).length === 3);
  assert.deepEqual(rateLines(lines).map((line) => line.endsWith(' account=work')), [true, false, false]);
});

test('a run on the machine\'s login posts a status line with no account (#953)', async (t) => {
  const { base, workers, lines } = await start(t);
  await postJson(`${base}/tasks/${TASK}/open`, { kind: 'claude' });
  await waitFor(() => workers.length === 1);
  await postStatus(base, workers[0]?.launch.ptyId ?? '');
  await waitFor(() => rateLines(lines).length === 1);
  assert.equal(rateLines(lines)[0]?.includes('account='), false);
});

const openShell = async (base: string): Promise<string> =>
  ((await (await postJson(`${base}/activities/${encodeURIComponent(localActivityId(WORKSPACE))}/shell`)).json()) as OpenResult).ptyId ?? '';
const register = (base: string, id: string): Promise<Response> =>
  hiveFetch(`${base}/hooks/terminals/${id}/session`, { method: 'POST', body: new URLSearchParams({ agent: 'claude' }) });

test('a captured session\'s reply carries the account env before the run\'s own lines, and its status line is attributed to the run\'s account (#953)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: { X: '1' }, account: 'work' }));
  const { base, lines } = await start(t);
  const id = await openShell(base);
  const [runId = '', count = '0', ...rest] = (await (await register(base, id)).text()).split('\n');
  assert.equal(rest.slice(0, Number(count))[0], 'X=1');
  await postStatus(base, runId);
  await waitFor(() => rateLines(lines).length === 1);
  assert.ok(rateLines(lines)[0]?.endsWith(' account=work'));
});

test('a refused account on the shim\'s register answers the refusal the shim exits on and leaves no capture, never the token (#953)', async (t) => {
  refuseClaude(t);
  const { base, server, lines } = await start(t);
  const id = await openShell(base);
  const answer = await register(base, id);
  assert.deepEqual([answer.status, await answer.text()], [200, `refused\n${REFUSAL}`]);
  assert.equal(server.getState()?.workers.some((w) => w.terminalId === id), false);
  assert.ok(noToken(lines));
});

const noCapture = (server: HiveServer, id: string): boolean => !server.getState()?.workers.some((w) => w.terminalId === id);
const GENERIC_REFUSAL = 'refused\naccount unavailable';

test('a plain error from the seam on the shim\'s register is a refusal too, with a fixed line and never its message (#953)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => { throw new Error(`boom ${FAKE_TOKEN}`); });
  const { base, server, lines } = await start(t);
  const id = await openShell(base);
  const answer = await register(base, id);
  assert.deepEqual([answer.status, await answer.text()], [200, GENERIC_REFUSAL]);
  assert.ok(noCapture(server, id));
  assert.ok(noToken(lines));
});

test('an account env the reply cannot carry is a refusal on the shim\'s register, not a 500 (#953)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: { X: `a\nb ${FAKE_TOKEN}` } }));
  const { base, server, lines } = await start(t);
  const id = await openShell(base);
  const answer = await register(base, id);
  assert.deepEqual([answer.status, await answer.text()], [200, GENERIC_REFUSAL]);
  assert.ok(noCapture(server, id));
  assert.ok(noToken(lines));
});

test('a refusal still answers when the exit it dispatches fails (#953)', async (t) => {
  refuseClaude(t);
  const { log, lines } = fakeLog();
  let armed = false;
  // dispatch logs the event first, so a log that fails on the exit is a dispatch that fails on it
  const failing = { ...log, debug: (message: string): void => { if (armed && message.startsWith('exit pty=')) throw new Error('log down'); log.debug(message); } };
  const { base } = await start(t, {}, { log: failing });
  const id = await openShell(base);
  armed = true;
  const answer = await register(base, id);
  assert.deepEqual([answer.status, await answer.text()], [200, `refused\n${REFUSAL}`]);
  assert.ok(noToken(lines));
});

test('the seam hands the runner gh\'s machine login, the GitHub account\'s own, whatever accounts.github selects (#962)', async (t) => {
  const seen: AccountCtx[] = [];
  t.mock.method(runners.claude, 'accountEnv', async (ctx: AccountCtx) => {
    seen.push(ctx);
    return { env: {} };
  });
  const machine = { ...LOGGED_OUT, invalidate: () => {} };
  const { base, workers } = await start(t, {}, { githubAccount: createGithubAccount({ machine }) });
  await postJson(`${base}/tasks/${TASK}/open`, { kind: 'claude' });
  await waitFor(() => workers.length === 1);
  assert.equal(seen[0]?.machineGithub, machine);
});

const COPILOT_ON = { agentEnabled: { claude: true, codex: true, copilot: true } };

test('a Copilot session whose account check refuses spawns nothing: gh logged out is copilot/missing, in the bar (#962)', async (t) => {
  const { base, server, workers } = await start(t, {}, { githubAccount: createGithubAccount({ machine: { ...LOGGED_OUT, invalidate: () => {} } }) }, COPILOT_ON);
  await postJson(`${base}/tasks/${TASK}/open`, { kind: 'copilot' });
  await waitFor(() => server.getState()?.error === 'account copilot missing');
  assert.equal(workers.length, 0);
});

test('with accounts.github selected, a terminal\'s launch and a captured session\'s reply both carry its GH_TOKEN (#961)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: {} }));
  const { base, workers } = await start(t, {}, {}, { accounts: { github: 'octo' } });
  const id = await openShell(base);
  await waitFor(() => workers.length === 1);
  assert.equal(workers[0]?.launch.env?.GH_TOKEN, GH_TEST);
  const [, count = '0', ...rest] = (await (await register(base, id)).text()).split('\n');
  assert.ok(rest.slice(0, Number(count)).includes(`GH_TOKEN=${GH_TEST}`), 'the reply exports it');
});

const gitlabPair = (worker: FakeWorker | undefined): (string | undefined)[] => [worker?.launch.env?.GITLAB_TOKEN, worker?.launch.env?.GITLAB_HOST];

test('in a workspace whose origin is on gitlab.com, with its account stored, a stage run and a workspace shell carry GITLAB_TOKEN and GITLAB_HOST; no log line holds the token (#1049)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: {} }));
  const { base, workers, lines } = await start(t, {}, { exec: originAt('git@gitlab.com:acme/app.git') });
  assert.deepEqual(await (await postJson(`${base}/tasks/${TASK}/start`, { base: null })).json(), { ok: true });
  await waitFor(() => workers.length === 1);
  await openShell(base);
  await waitFor(() => workers.length === 2);
  assert.deepEqual(workers.map(gitlabPair), [[GL_TEST, 'gitlab.com'], [GL_TEST, 'gitlab.com']]);
  assert.ok(lines.every((line) => !line.includes(GL_TEST)), 'no log line');
});

test('in a workspace whose origin is on GitHub, a workspace shell starts with neither GitLab variable, though a GitLab account is stored (#1049)', async (t) => {
  const { base, workers } = await start(t, {}, { exec: originAt('git@github.com:acme/app.git') });
  await openShell(base);
  await waitFor(() => workers.length === 1);
  assert.deepEqual(gitlabPair(workers[0]), [undefined, undefined]);
});

test('a captured session in a workspace on gitlab.com exports GITLAB_TOKEN and GITLAB_HOST in its reply; no log line holds the token (#1049)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: {} }));
  const { base, lines } = await start(t, {}, { exec: originAt('git@gitlab.com:acme/app.git') });
  const id = await openShell(base);
  const [, count = '0', ...rest] = (await (await register(base, id)).text()).split('\n');
  assert.deepEqual(rest.slice(0, Number(count)).filter((line) => line.startsWith('GITLAB_')), [`GITLAB_TOKEN=${GL_TEST}`, 'GITLAB_HOST=gitlab.com']);
  assert.ok(lines.every((line) => !line.includes(GL_TEST)), 'no log line');
});

const HOST_GH = 'not-a-real-token-1332-host';
const DISTRO_GH = 'not-a-real-token-1332-distro';
const LOGIN_OF: Record<string, string> = { [HOST_GH]: 'host-login', [DISTRO_GH]: 'distro-login', [GH_TEST]: 'octo' };
const hostGh: GhToken = { login: async () => LOGIN_OF[HOST_GH] ?? '', token: async () => HOST_GH, invalidate: () => {} };
// GitHub's answer to the check (#962): the login the bearer belongs to, entitled
const githubUser = (async (_url: string | URL | Request, init?: RequestInit) => {
  const token = (new Headers(init?.headers).get('authorization') ?? '').slice('Bearer '.length);
  return new Response(JSON.stringify({ login: LOGIN_OF[token], quota_snapshots: { chat: { unlimited: true } } }));
}) as typeof fetch;

interface Placed extends Hive { asked: (NodeJS.ProcessEnv | undefined)[]; seen: AccountCtx[]; copilot(): Promise<Record<string, string> | undefined> }

// #1332: a Hive with a host's gh logged in and a distro X whose gh has a login of its own, its workspace on `machine`. asked: the env of each
// gh call X got; seen: what Copilot's own check was given; copilot(): the env of a Copilot session opened in the workspace
async function placed(t: TestContext, machine: string, settings: Record<string, unknown> = {}): Promise<Placed> {
  const asked: Placed['asked'] = [];
  const seen: AccountCtx[] = [];
  t.mock.method(runners.copilot, 'accountEnv', (ctx: AccountCtx) => { seen.push(ctx); return copilotAccountEnv(ctx, { fetch: githubUser }); });
  t.mock.method(runners.copilot, 'runFiles', () => []); // no instructions file left in the temp folder: no pty ends here to remove it
  const onX: Exec = async (file, args, opts) => {
    if (file !== 'gh') return { stdout: '' };
    asked.push(opts?.env);
    return { stdout: args[0] === 'auth' ? `${DISTRO_GH}\n` : `${LOGIN_OF[DISTRO_GH]}\n` };
  };
  const workspaces = machine === 'local' ? {} : { workspaces: workspacesAt('/home/u/site').map((w) => ({ ...w, machine })) };
  const hive = await start(t, {}, ({ home, spawn, credentialsEnv }) => ({
    githubAccount: createGithubAccount({ machine: hostGh, env: credentialsEnv }),
    machines: wslMachines(fakeMachine({ exec: async () => ({ stdout: '' }), launch: spawn, home }), { X: fakeWsl('X', { exec: onX, launch: spawn, home }) }),
  }), { ...COPILOT_ON, ...workspaces, ...settings });
  const copilot = async (): Promise<Record<string, string> | undefined> => {
    await hive.server.dispatch({ type: 'newLocalSession', activityId: localActivityId(WORKSPACE), agent: 'copilot' });
    await waitFor(() => hive.workers.length === 1);
    return hive.workers[0]?.launch.env;
  };
  return { ...hive, asked, seen, copilot };
}
const isOwnLogin = (env: NodeJS.ProcessEnv | undefined): boolean => env?.GH_TOKEN === '' && env.GITHUB_TOKEN === '';

test('with no Copilot account chosen, a run on a distro carries the distro\'s gh token and the host\'s holder is not asked; a local run carries the host\'s (#1332)', async (t) => {
  await t.test('distro', async (s) => {
    const { copilot, seen } = await placed(s, 'wsl:X');
    assert.equal((await copilot())?.COPILOT_GITHUB_TOKEN, DISTRO_GH);
    assert.deepEqual(seen.map((ctx) => ctx.machineGithub === hostGh), [false]);
  });
  await t.test('local', async (s) => {
    const { copilot, seen, asked } = await placed(s, 'local');
    assert.equal((await copilot())?.COPILOT_GITHUB_TOKEN, HOST_GH);
    assert.deepEqual([seen.map((ctx) => ctx.machineGithub === hostGh), asked], [[true], []]);
  });
});

test('with only a GitHub account chosen, the distro\'s gh is asked with empty token variables: its own token is Copilot\'s, the chosen one stays GH_TOKEN (#1332)', async (t) => {
  const { copilot, asked } = await placed(t, 'wsl:X', { accounts: { github: 'octo' } });
  const env = await copilot();
  assert.deepEqual([env?.COPILOT_GITHUB_TOKEN, env?.GH_TOKEN], [DISTRO_GH, GH_TEST]);
  assert.ok(asked.length > 0 && asked.every(isOwnLogin), JSON.stringify(asked.map((given) => Object.keys(given ?? {}))));
});

test('with a Copilot account chosen, a run on a distro carries that account\'s token and the distro\'s gh is not asked (#1332)', async (t) => {
  const { copilot, asked } = await placed(t, 'wsl:X', { accounts: { copilot: 'octo' } });
  assert.equal((await copilot())?.COPILOT_GITHUB_TOKEN, GH_TEST);
  assert.deepEqual(asked, []);
});

test('an activity frozen on a distro whose workspace is now local uses the distro\'s token (#1332)', async (t) => {
  const { copilot, server } = await placed(t, 'local');
  const { workspaces, sourceWorkspaces, commands, workspaceColors } = server.getState()!;
  const onX = { type: 'setWorkspaces' as const, sourceWorkspaces, commands, workspaceColors, workspaceMachines: { [WORKSPACE]: 'wsl:X' } };
  await server.dispatch({ ...onX, workspaces: [] }); // the local activity goes, and is born again on X; the config still says local
  await server.dispatch({ ...onX, workspaces });
  assert.equal((await copilot())?.COPILOT_GITHUB_TOKEN, DISTRO_GH);
});
