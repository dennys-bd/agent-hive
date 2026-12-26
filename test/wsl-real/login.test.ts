// An account's login in the real distro (#1335): the lane has no account, so stand-ins speak for claude and gh. What only a person can see,
// Windows' browser reaching the distro's localhost, is not here.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { createClaudeAdd } from '../../src/claude-account.js';
import { createGithubAdd } from '../../src/github-login-gh.js';
import type { Machine } from '../../src/machine.js';
import { nodePtySpawn } from '../../src/pty-spawn.js';
import { loginsDir } from '../../src/wsl/distro-home.js';
import { distroClaudePlace, distroGhPlace, type DistroLoginDeps } from '../../src/wsl/distro-login.js';
import type { RunFile } from '../../src/wsl/wsl-exe.js';
import { fakeLog } from '../fakes.js';
import { homeOf, isRunning, realWsl, within } from './real-wsl.js';

const LOGIN_MS = 30_000;
const LINK = 'https://claude.test/authorize?a=1&b=%2Fcallback';
const EXECUTABLE = 0o755;
const runFile: RunFile = (file, args, opts) => promisify(execFile)(file, args, opts);

// The distro with a stand-in first on its PATH
async function lane(t: TestContext, name: string, script: string): Promise<DistroLoginDeps> {
  const { machine, freshDir } = realWsl(t);
  const bin = await freshDir();
  const file = machine.paths.join(bin, name);
  await machine.fs.writeFile(file, script);
  await machine.fs.chmod(file, EXECUTABLE);
  await homeOf(machine);
  const withStandIn: Machine = { ...machine, info: () => ({ ...machine.info(), path: `${bin}:${machine.info().path}` }) };
  const wsl = { command: ['wsl.exe'], run: runFile, env: process.env };
  return { machine: withStandIn, wsl, spawnPty: nodePtySpawn, hostEnv: process.env, hostCwd: tmpdir(), isStopped: async () => false, log: fakeLog().log };
}
const isEmpty = (machine: Machine) => async (): Promise<boolean> => (await machine.fs.readdir(loginsDir(machine))).length === 0;

test('claude\'s stand-in hands its link to BROWSER and prints a token: the status carries the link, the token is stored, the folder goes (#1335)', async (t) => {
  const deps = await lane(t, 'claude', `#!/bin/sh
"$BROWSER" '${LINK}'
sleep 5
printf 'sk-ant-oat01-%095d\\r\\n' 0
echo 'Store this token securely.'
sleep 5
`);
  const stored: string[] = [];
  const add = createClaudeAdd({ place: async () => distroClaudePlace(deps), save: async (_name, { token }) => { stored.push(token); }, log: deps.log as ReturnType<typeof fakeLog>['log'] });
  t.after(() => add.close());
  add.start('lane');
  await within(LOGIN_MS, async () => 'url' in add.status(), 'the link', () => JSON.stringify(add.status()));
  assert.deepEqual(add.status(), { state: 'pending', name: 'lane', url: LINK });
  await within(LOGIN_MS, async () => add.status().state !== 'pending', 'the end');
  assert.deepEqual([add.status(), stored], [{ state: 'connected', name: 'lane' }, [`sk-ant-oat01-${'0'.repeat(95)}`]]);
  await within(LOGIN_MS, isEmpty(deps.machine), 'an empty logins folder');
});

test('a cancel ends claude\'s stand-in inside the distro (#1335)', async (t) => {
  const marker = `sleep ${randomInt(600_000, 700_000)}`;
  const deps = await lane(t, 'claude', `#!/bin/sh\n${marker}\n`);
  const add = createClaudeAdd({ place: async () => distroClaudePlace(deps), save: async () => undefined, log: fakeLog().log });
  t.after(() => add.close());
  add.start('lane');
  await within(LOGIN_MS, () => isRunning(deps.machine, marker), 'the stand-in');
  add.cancel();
  await within(LOGIN_MS, async () => !(await isRunning(deps.machine, marker)), 'no stand-in left');
});

test('gh\'s stand-in logs in with no terminal and an empty GH_TOKEN: the code shows, the token is stored, the folder goes (#1335)', async (t) => {
  const deps = await lane(t, 'gh', `#!/bin/sh
if [ "$2" = token ]; then cat "$GH_CONFIG_DIR/hosts.yml"; exit; fi
cat >/dev/null
echo '! First copy your one-time code: AB12-CD34' >&2
echo 'Open this URL to continue in your web browser: https://github.com/login/device' >&2
sleep 3
echo "fake-lane-\${GH_TOKEN:-none}" > "$GH_CONFIG_DIR/hosts.yml"
`);
  const stored: string[] = [];
  const add = createGithubAdd({ place: async () => distroGhPlace(deps), store: async (token) => { stored.push(token); return 'lane'; }, log: fakeLog().log });
  t.after(() => add.close());
  add.start();
  await within(LOGIN_MS, async () => 'code' in add.status(), 'the code', () => JSON.stringify(add.status()));
  await within(LOGIN_MS, async () => add.status().state !== 'pending', 'the end');
  assert.deepEqual([add.status(), stored], [{ state: 'connected', login: 'lane' }, ['fake-lane-none']]);
  await within(LOGIN_MS, isEmpty(deps.machine), 'an empty logins folder');
});
