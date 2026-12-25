import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { saveGithubCredential } from '../src/credentials.js';
import { createGithubAccount, defaultGithubToken, ghEnvOf, ghLoginsOf, ghMachines, withGhEnv, NO_TOKEN_MESSAGE, selectionOf, switchSelection, type GithubAccount, type GithubSelection } from '../src/github-account.js';
import { NO_GH_TOKEN_MESSAGE, type GhToken } from '../src/github-token.js';
import type { ExecOptions, MachineExec } from '../src/machine.js';
import { isNotConnected } from '../src/source-errors.js';
import type { CombConfig, Credentials } from '../src/types.js';
import { fakeMachine, fakeMachines } from './fake-machine.js';
import { workspacesAt } from './fakes.js';
import { tempDir } from './temp-dir.js';

const ALICE = `test-${randomUUID()}`;
const BOB = `test-${randomUUID()}`;
const SEVERAL = 'several GitHub logins are stored: choose one in "accounts.github"';

test('defaultGithubToken: the only stored login\'s token, the instruction with none, a failure naming accounts.github with several (#959)', async (t) => {
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'gh-default-') };
  await assert.rejects(defaultGithubToken(env), { message: NO_TOKEN_MESSAGE });
  await saveGithubCredential('alice', { token: ALICE }, env);
  assert.equal(await defaultGithubToken(env), ALICE);
  await saveGithubCredential('bob', { token: BOB }, env);
  await assert.rejects(defaultGithubToken(env), { message: SEVERAL });
});

const GH = `test-${randomUUID()}`;
const REFUSED_ALICE = 'the token of alice was refused: log in again in Settings';

// gh's holder as a counter: its login is gh-user, its token GH, every call recorded
function machine(): { holder: GhToken; calls: string[] } {
  const calls: string[] = [];
  const holder: GhToken = {
    login: async () => { calls.push('login'); return 'gh-user'; },
    token: async () => { calls.push('token'); return GH; },
    invalidate: () => { calls.push('invalidate'); },
  };
  return { holder, calls };
}

// The account over a fake store holding `logins` (login → token), with `selection` applied
function accountOver(logins: Record<string, string>, selection: GithubSelection): { account: GithubAccount; calls: string[] } {
  const gh = machine();
  const github = Object.fromEntries(Object.entries(logins).map(([login, token]) => [login, { token }]));
  const account = createGithubAccount({ machine: gh.holder, credentials: async (): Promise<Credentials> => ({ github }) });
  account.use(selection);
  return { account, calls: gh.calls };
}

test('a stored login named in accounts.github answers itself and its token in cli and api, never reading gh (#959)', async () => {
  for (const auth of ['cli', 'api'] as const) {
    const { account, calls } = accountOver({ alice: ALICE, bob: BOB }, { auth, github: 'alice' });
    assert.equal(await account.selected.login(), 'alice');
    assert.equal(await account.selected.token(), ALICE);
    account.selected.invalidate();
    assert.deepEqual(calls, [], `${auth}: no gh auth token, no hosts.yml`);
    assert.equal(await account.selected.refusal(), REFUSED_ALICE);
  }
});

test('a named login with no stored token rejects naming accounts.github and the login, never falling back to gh (#959)', async () => {
  const { account, calls } = accountOver({ bob: BOB }, { auth: 'cli', github: 'alice' });
  const message = '"accounts.github" names alice, which has no stored token: log in again in Settings';
  await assert.rejects(account.selected.login(), { message });
  await assert.rejects(account.selected.token(), { message });
  assert.deepEqual(calls, []);
});

test('no selection in cli is the machine\'s login, token and invalidate, as today; its 401 has no refusal (#959)', async () => {
  const { account, calls } = accountOver({ alice: ALICE }, { auth: 'cli' });
  assert.equal(await account.selected.login(), 'gh-user');
  assert.equal(await account.selected.token(), GH);
  account.selected.invalidate();
  assert.deepEqual(calls, ['login', 'token', 'invalidate']);
  assert.equal(await account.selected.refusal(), undefined);
});

test('no selection in api: the only stored login; none is no login; several fail naming accounts.github (#959)', async () => {
  const one = accountOver({ alice: ALICE }, { auth: 'api' }).account;
  assert.equal(await one.selected.login(), 'alice');
  assert.equal(await one.selected.token(), ALICE);
  assert.equal(await one.selected.refusal(), REFUSED_ALICE);
  const none = accountOver({}, { auth: 'api' }).account;
  assert.equal(await none.selected.login(), '');
  await assert.rejects(none.selected.token(), { message: NO_TOKEN_MESSAGE });
  assert.equal(await none.selected.refusal(), undefined);
  const several = accountOver({ alice: ALICE, bob: BOB }, { auth: 'api' }).account;
  await assert.rejects(several.selected.login(), { message: SEVERAL });
  await assert.rejects(several.selected.token(), { message: SEVERAL });
});

test('machine answers gh whatever the selection; tokenOf answers a stored login and rejects naming an absent one (#959)', async () => {
  const { account } = accountOver({ alice: ALICE, bob: BOB }, { auth: 'api', github: 'alice' });
  assert.equal(await account.machine.login(), 'gh-user');
  assert.equal(await account.machine.token(), GH);
  assert.equal(await account.tokenOf('bob'), BOB);
  await assert.rejects(account.tokenOf('carol'), /carol/);
  await assert.rejects(account.tokenOf('toString'), /toString/, 'own entries only');
});

test('use changes the next call\'s answer, the first selection is cli with nothing named, and no message carries a token (#959)', async () => {
  const fresh = createGithubAccount({ machine: machine().holder, credentials: async () => ({}) });
  assert.deepEqual(fresh.selection(), { auth: 'cli' });
  const { account } = accountOver({ alice: ALICE, bob: BOB }, { auth: 'cli', github: 'alice' });
  account.use({ auth: 'cli', github: 'bob' });
  assert.equal(await account.selected.token(), BOB);
  const absent = account.tokenOf('carol');
  account.use({ auth: 'api' });
  const failures = [absent, account.selected.token()];
  for (const failure of failures) {
    const err = await failure.then(() => undefined, (e: Error) => e);
    assert.ok(err && ![ALICE, BOB, GH].some((token) => err.message.includes(token)), err?.message);
  }
});

test('switchSelection applies the next selection, undo puts the previous back, changed follows accounts.github (#959)', () => {
  const account = createGithubAccount({ machine: machine().holder, credentials: async () => ({}) });
  account.use({ auth: 'cli', github: 'alice' });
  assert.equal(switchSelection(account, { auth: 'api', github: 'alice' }).changed, false, 'auth alone is no switch of login');
  const moved = switchSelection(account, { auth: 'api', github: 'bob' });
  assert.equal(moved.changed, true);
  assert.deepEqual(account.selection(), { auth: 'api', github: 'bob' });
  moved.undo();
  assert.deepEqual(account.selection(), { auth: 'api', github: 'alice' });
});

test('switchSelection: with no account chosen, a distro added or removed is a switch of login too; with one chosen it is not (#1329)', () => {
  const account = createGithubAccount({ machine: machine().holder, credentials: async () => ({}) });
  const X: GithubSelection = { auth: 'cli', distros: ['wsl:X'] };
  assert.equal(switchSelection(account, X).changed, true, 'the first distro');
  assert.equal(switchSelection(account, { auth: 'cli', distros: ['wsl:X'] }).changed, false);
  assert.equal(switchSelection(account, { auth: 'cli' }).changed, true, 'the last one gone');
  account.use({ auth: 'cli', github: 'alice' });
  assert.equal(switchSelection(account, { ...X, github: 'alice' }).changed, false);
});

test('selectionOf reads auth.github, cli when absent, and accounts.github (#959)', () => {
  assert.deepEqual(selectionOf({ accounts: {}, comb: combOf() }), { auth: 'cli' });
  assert.deepEqual(selectionOf({ auth: { github: 'api' }, accounts: { github: 'alice', claude: 'work' }, comb: combOf() }), { auth: 'api', github: 'alice' });
});

const GH_TEST = 'gho_test'; // a placeholder, never a real token
const MISSING_ALICE = '"accounts.github" names alice, which has no stored token: log in again in Settings';

// An exec that records each call's file and options exactly as it received them
function recorder(): { exec: MachineExec; calls: { file: string; opts: ExecOptions | undefined }[] } {
  const calls: { file: string; opts: ExecOptions | undefined }[] = [];
  return { calls, exec: async (file, _args, opts) => { calls.push({ file, opts }); return { stdout: '' }; } };
}

test('ghEnvOf: {} with nothing named, in cli and in api with one stored login; a named stored login\'s GH_TOKEN; the missing message for one with no token (#961)', async () => {
  assert.deepEqual(await ghEnvOf(accountOver({ alice: GH_TEST }, { auth: 'cli' }).account), {});
  assert.deepEqual(await ghEnvOf(accountOver({ alice: GH_TEST }, { auth: 'api' }).account), {}, 'only accounts.github selects');
  assert.deepEqual(await ghEnvOf(accountOver({ alice: GH_TEST }, { auth: 'cli', github: 'alice' }).account), { GH_TOKEN: GH_TEST });
  await assert.rejects(ghEnvOf(accountOver({}, { auth: 'cli', github: 'alice' }).account), { message: MISSING_ALICE });
});

test('withGhEnv with a stored login: a gh call with no env gets GH_TOKEN over the daemon\'s env; a gh call with its own env and a git call pass as given (#961)', async () => {
  const r = recorder();
  const exec = withGhEnv(r.exec, async () => ({ GH_TOKEN: GH_TEST }));
  const own = { env: { GH_CONFIG_DIR: 'scratch' } };
  await exec('gh', ['api', 'user'], { timeout: 5 });
  await exec('gh', ['auth', 'token'], own);
  await exec('git', ['status']);
  assert.deepEqual(r.calls[0]?.opts, { timeout: 5, env: { ...process.env, GH_TOKEN: GH_TEST } });
  assert.equal(r.calls[1]?.opts, own, 'its own env, the same object');
  assert.deepEqual([r.calls[2]?.file, r.calls[2]?.opts], ['git', undefined]);
});

test('withGhEnv on the machine\'s login hands every option through as given, adding no env key (#961)', async () => {
  const r = recorder();
  const exec = withGhEnv(r.exec, async () => ({}));
  const opts = { timeout: 5 };
  await exec('gh', ['api', 'user'], opts);
  await exec('gh', ['api', 'user']);
  assert.equal(r.calls[0]?.opts, opts, 'the same object');
  assert.equal(r.calls[1]?.opts, undefined);
});

test('withGhEnv with a named login that has no token: the gh call rejects and the exec is never called (#961)', async () => {
  const r = recorder();
  const { account } = accountOver({}, { auth: 'cli', github: 'alice' });
  await assert.rejects(withGhEnv(r.exec, () => ghEnvOf(account))('gh', ['api', 'user']), { message: MISSING_ALICE });
  assert.equal(r.calls.length, 0);
});

test('ghMachines wraps every machine the registry hands out once: local and for() answer one object, its gh calls get the env, the rest stays (#961)', async () => {
  const r = recorder();
  const machine = fakeMachine({ exec: r.exec });
  const machines = ghMachines(fakeMachines(machine), async () => ({ GH_TOKEN: GH_TEST }));
  assert.equal(machines.for({}), machines.local);
  assert.equal(machines.for({ machine: 'local' }), machines.for({}));
  await machines.for({}).exec('gh', ['api', 'user']);
  assert.equal(r.calls[0]?.opts?.env?.GH_TOKEN, GH_TEST);
  assert.deepEqual([machines.local.id, machines.local.paths, machines.local.fs], [machine.id, machine.paths, machine.fs]);
});

test('ghMachines hands a machine that is not the local one only the selection\'s env, never the daemon\'s (#961)', async () => {
  const r = recorder();
  const remote = { ...fakeMachine({ exec: r.exec }), id: 'wsl:Ubuntu' };
  const machines = ghMachines({ local: fakeMachine(), for: () => remote }, async () => ({ GH_TOKEN: GH_TEST }));
  await machines.for({ machine: 'wsl:Ubuntu' }).exec('gh', ['api', 'user'], { timeout: 5 });
  assert.deepEqual(r.calls[0]?.opts, { timeout: 5, env: { GH_TOKEN: GH_TEST } });
});

function combOf(...machines: string[]): CombConfig {
  const [workspace] = workspacesAt('/repo');
  return { prefix: 'HIVE', workspaces: machines.map((machine, i) => ({ ...workspace, name: `w${i}`, machine })), sources: [], flows: [], commands: [], hiveSource: true, createIn: 'hive' };
}
const X_TOKEN = `test-${randomUUID()}`;
const Y_TOKEN = `test-${randomUUID()}`;
// gh's holder that can be logged out ('' is no token), recording under `name` each call it gets
function holder(name: string, token: () => string, calls: string[]): GhToken {
  return {
    login: async () => { calls.push(`${name} login`); return token() === '' ? '' : `${name}-user`; },
    token: async () => { calls.push(`${name} token`); if (token() === '') throw new Error(NO_GH_TOKEN_MESSAGE); return token(); },
    invalidate: () => { calls.push(`${name} invalidate`); },
  };
}
// The account of a host whose gh prints `tokens.host`, over the distros X and Y
function onDistros(tokens: { host: string; x: string; y: string }, selection: GithubSelection, isReady = true) {
  const calls: string[] = [];
  const account = createGithubAccount({ machine: holder('host', () => tokens.host, calls), credentials: async (): Promise<Credentials> => ({ github: { alice: { token: ALICE } } }) });
  account.use(selection);
  const distros: Record<string, GhToken> = { 'wsl:X': holder('x', () => tokens.x, calls), 'wsl:Y': holder('y', () => tokens.y, calls) };
  if (isReady) account.readDistros((machine) => distros[machine]);
  return { account, calls };
}
const BOTH: GithubSelection = { auth: 'cli', distros: ['wsl:X', 'wsl:Y'] };

test('selectionOf names the config\'s distros in the Comb\'s order, each once, and leaves the key out with none (#1329)', () => {
  assert.deepEqual(selectionOf({ accounts: {}, comb: combOf('wsl:Y', 'local', 'wsl:X', 'wsl:Y') }), { auth: 'cli', distros: ['wsl:Y', 'wsl:X'] });
  assert.deepEqual(selectionOf({ accounts: {}, comb: combOf('local') }), { auth: 'cli' });
});

test('a host with a login answers itself and wakes no distro (#1329)', async () => {
  const { account, calls } = onDistros({ host: GH, x: X_TOKEN, y: Y_TOKEN }, BOTH);
  assert.deepEqual([await account.selected.token(), await account.selected.login()], [GH, 'host-user']);
  assert.ok(calls.every((call) => call.startsWith('host')));
});

test('a host with no login reads with the first distro that answers, in order, asked again on each call (#1329)', async () => {
  const tokens = { host: '', x: '', y: Y_TOKEN };
  const { account, calls } = onDistros(tokens, BOTH);
  assert.deepEqual([await account.selected.token(), await account.selected.login()], [Y_TOKEN, 'y-user']);
  tokens.x = X_TOKEN;
  assert.deepEqual([await account.selected.token(), await account.selected.login()], [X_TOKEN, 'x-user']);
  account.selected.invalidate();
  assert.deepEqual(calls.slice(-3), ['host invalidate', 'x invalidate', 'y invalidate']);
  assert.equal(await account.selected.refusal(), undefined);
});

test('no distro with a login answers the host\'s own message and no login (#1329)', async () => {
  const { account } = onDistros({ host: '', x: '', y: '' }, BOTH);
  await assert.rejects(account.selected.token(), { message: NO_GH_TOKEN_MESSAGE });
  assert.equal(await account.selected.login(), '');
});

test('ghLoginsOf names the host\'s login and every distro\'s, each failure an empty name, so the report masks them all (#1329)', async () => {
  const { account } = onDistros({ host: GH, x: X_TOKEN, y: '' }, BOTH);
  const down: GhToken = { login: async () => { throw new Error('unavailable'); }, token: async () => Y_TOKEN, invalidate: () => undefined };
  const distros: Record<string, GhToken> = { 'wsl:X': holder('x', () => X_TOKEN, []), 'wsl:Y': down };
  assert.deepEqual(await ghLoginsOf(account, (machine) => distros[machine]), ['host-user', 'host-user', 'x-user', '']);
});

test('before the machines exist a host with no login is not connected, which defers the source; with no distro it fails as today (#1329)', async () => {
  const tokens = { host: '', x: X_TOKEN, y: '' };
  const { account } = onDistros(tokens, BOTH, false);
  await assert.rejects(account.selected.token(), (err) => isNotConnected(err));
  assert.equal(await account.selected.login(), '');
  account.use({ auth: 'cli' });
  await assert.rejects(account.selected.token(), { message: NO_GH_TOKEN_MESSAGE });
});

test('a chosen account or auth.github api asks no distro, and neither account.machine nor ghEnvOf ever answers a distro\'s token (#1329)', async () => {
  const tokens = { host: '', x: X_TOKEN, y: Y_TOKEN };
  for (const selection of [{ ...BOTH, github: 'alice' }, { ...BOTH, auth: 'api' as const }]) {
    const { account, calls } = onDistros(tokens, selection);
    assert.equal(await account.selected.token(), ALICE);
    assert.deepEqual(calls, []);
  }
  const { account } = onDistros(tokens, BOTH);
  await assert.rejects(account.machine.token(), { message: NO_GH_TOKEN_MESSAGE });
  assert.deepEqual(await ghEnvOf(account), {});
});
