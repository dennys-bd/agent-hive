import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeCredentials } from '../src/credentials.js';
import { accountCall, AccountGoneError, listAccounts, remoteEnv, type RemoteAccountDeps } from '../src/new-workspace-accounts.js';
import type { Exec, MachineId } from '../src/types.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { tempDir } from './temp-dir.js';

const TOKEN = `test-${randomUUID()}`; // built at run time: no token in a fixture
const OTHER = `test-${randomUUID()}`;
const missing = (): Error => Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
const failed = (stderr: string): Error => Object.assign(new Error('Command failed'), { code: 1, stderr });

type Answer = string | Error;
// gh and glab by their argv, joined; anything else answers nothing
const tools = (answers: Record<string, Answer>): Exec => async (file, args) => {
  const answer = answers[[file, ...args].join(' ')] ?? answers[file] ?? '';
  if (answer instanceof Error) throw answer;
  return { stdout: answer };
};

async function depsOf(t: TestContext, { gh = '', hosts = ['git.example.com'] }: { gh?: string; hosts?: string[] } = {}): Promise<RemoteAccountDeps> {
  const credentialsEnv = { XDG_CONFIG_HOME: await tempDir(t, 'remote-accounts-') };
  await writeCredentials({ github: { Ana: { token: TOKEN } }, gitlab: { 'git.example.com': { token: OTHER, username: 'ana' }, 'gone.example.com': { token: OTHER, username: 'ana' } } }, credentialsEnv);
  return {
    credentialsEnv, env: { PATH: '/bin', GH_TOKEN: 'selected', GITLAB_TOKEN: 'selected', GITLAB_URI: 'x' }, gitlabHosts: () => hosts,
    tokenOf: async (login) => { if (login !== 'Ana') throw new Error('no stored token'); return TOKEN; },
    ghOf: () => ({ login: async () => gh, token: async () => '', invalidate: () => undefined }),
  };
}

test('both origins are listed, a duplicate once as the Hive\'s, and a host outside gitlabHosts left out (#1400)', async (t) => {
  const deps = await depsOf(t, { gh: 'ana' });
  const machine = fakeMachine({ exec: tools({ 'glab api user --hostname gitlab.com': '{"username":"bia"}', 'glab api user --hostname git.example.com': '{"username":"ANA"}' }) });
  assert.deepEqual(await listAccounts(deps, machine, true), {
    accounts: [
      { host: 'github.com', login: 'Ana', from: 'hive' }, { host: 'git.example.com', login: 'ana', from: 'hive' }, { host: 'gitlab.com', login: 'bia', from: 'machine' },
    ],
    missing: [], unread: [],
  });
});

test('a missing tool keeps its stored accounts; a signed-out one is neither missing nor unread; another failure is unread (#1400)', async (t) => {
  const deps = await depsOf(t);
  const none = await listAccounts(deps, fakeMachine({ exec: tools({ gh: missing(), glab: missing() }) }), true);
  assert.deepEqual([none.missing, none.unread, none.accounts.length], [['gh', 'glab'], [], 2]);
  const out = await listAccounts(deps, fakeMachine({ exec: tools({ glab: failed('glab: 401 Unauthorized (HTTP 401)') }) }), true);
  assert.deepEqual([out.missing, out.unread], [[], []]);
  const lost = await listAccounts(deps, fakeMachine({ exec: tools({ glab: failed('dial tcp: no such host') }) }), true);
  assert.deepEqual([lost.missing, lost.unread], [[], ['glab']]);
});

test('a machine that cannot be asked lists the stored accounts, with both tools unread (#1400)', async (t) => {
  const deps = await depsOf(t);
  const asleep = { ...fakeWsl('Ubuntu', { exec: async () => assert.fail('a stopped distro was called') }) };
  assert.deepEqual((await listAccounts(deps, asleep, false)).unread, ['gh', 'glab']);
  const down = await listAccounts(deps, fakeWsl('Ubuntu', { isDown: () => true }), true);
  assert.deepEqual([down.unread, down.accounts.length], [['gh', 'glab'], 2]);
});

test('remoteEnv names the chosen account alone, on this machine and on a distro (#1400)', () => {
  const base = { PATH: '/bin', GH_TOKEN: 'selected', GITHUB_TOKEN: 'selected', GITLAB_TOKEN: 'selected', GITLAB_URI: 'x' };
  const at = (host: string, from: 'hive' | 'machine', machine: MachineId): NodeJS.ProcessEnv => remoteEnv({ host, login: 'ana', from }, from === 'hive' ? TOKEN : undefined, machine, base);
  assert.deepEqual(at('github.com', 'hive', 'local'), { PATH: '/bin', GH_HOST: 'github.com', GH_TOKEN: TOKEN });
  assert.deepEqual(at('github.com', 'machine', 'local'), { PATH: '/bin', GH_HOST: 'github.com' });
  assert.deepEqual(at('gitlab.com', 'hive', 'local'), { PATH: '/bin', GITLAB_HOST: 'gitlab.com', GITLAB_TOKEN: TOKEN });
  assert.deepEqual(at('gitlab.com', 'machine', 'local'), { PATH: '/bin', GITLAB_HOST: 'gitlab.com' });
  for (const host of ['github.com', 'gitlab.com']) {
    for (const from of ['hive', 'machine'] as const) {
      const env = at(host, from, 'wsl:Ubuntu');
      assert.equal('PATH' in env, false, 'the daemon\'s environment reached a distro');
      assert.ok(!Object.values(env).includes('selected'));
      assert.equal(env.GH_TOKEN, host === 'github.com' && from === 'hive' ? TOKEN : '', 'an absent GH_TOKEN would be lent the selected account\'s');
    }
  }
});

test('a stored account that is gone, or whose host now holds another login, is never replaced by another (#1400)', async (t) => {
  const deps = await depsOf(t);
  const machine = fakeMachine();
  await assert.rejects(accountCall(deps, { host: 'github.com', login: 'bia', from: 'hive' }, machine), AccountGoneError);
  await assert.rejects(accountCall(deps, { host: 'git.example.com', login: 'bia', from: 'hive' }, machine), AccountGoneError);
  assert.equal((await accountCall(deps, { host: 'git.example.com', login: 'ana', from: 'hive' }, machine)).secret, OTHER);
  assert.equal((await accountCall(deps, { host: 'gitlab.com', login: 'bia', from: 'machine' }, machine)).secret, undefined);
});

test('a call runs with the account\'s environment, under what the call adds (#1400)', async (t) => {
  const seen: (NodeJS.ProcessEnv | undefined)[] = [];
  const machine = fakeMachine({ exec: async (_file, _args, opts) => { seen.push(opts?.env); return { stdout: '' }; } });
  const { exec } = await accountCall(await depsOf(t), { host: 'github.com', login: 'Ana', from: 'hive' }, machine);
  await exec('gh', ['api', 'user'], { env: { EXTRA: '1' } });
  assert.deepEqual(seen, [{ PATH: '/bin', GH_HOST: 'github.com', GH_TOKEN: TOKEN, EXTRA: '1' }]);
});
