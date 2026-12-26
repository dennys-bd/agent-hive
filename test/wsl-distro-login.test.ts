import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { GH_LOGIN_ARGS } from '../src/github-login-gh.js';
import { MachineError } from '../src/machine.js';
import { posixShell } from '../src/posix-shell.js';
import { distroClaudePlace, distroGhPlace, type DistroLoginDeps, OPENER_SCRIPT } from '../src/wsl/distro-login.js';
import { CWD_WRAPPER } from '../src/wsl/wsl-exe.js';
import { DISTRO_PATH, LOGINS, loginDistro, type LoginDistro } from './fake-login-distro.js';
import { fakeLog, type FakePty, fakePtys } from './fakes.js';
import { tempDir } from './temp-dir.js';

const LINK = 'https://claude.test/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcallback&state=a_b-c';

interface Rig { distro: LoginDistro; deps: DistroLoginDeps; ptys: FakePty[]; lines: string[] }
function rig(isStopped = false): Rig {
  const distro = loginDistro();
  const { spawnPty, ptys } = fakePtys();
  const { log, lines } = fakeLog();
  const wsl = { command: ['wsl.exe'], run: async () => assert.fail('no wsl.exe call of its own'), env: {} };
  return { distro, ptys, lines, deps: { machine: distro.machine, wsl, spawnPty, hostEnv: { KEEP: 'kept', PATH: 'C:\\bin' }, hostCwd: 'C:\\home', isStopped: async () => isStopped, log } };
}

test('gh logs in through the distro\'s process, its stdin ended, with a scratch folder of its own and every inherited token empty (#1335)', async () => {
  const { distro, deps } = rig();
  const place = distroGhPlace(deps);
  assert.equal(place.machine, 'wsl:Ubuntu');
  await place.makeDir();
  place.spawn();
  const [gh] = distro.processes;
  const dir = String(gh.options.env.GH_CONFIG_DIR);
  assert.match(dir, new RegExp(`^${LOGINS}/[0-9a-f-]{36}$`));
  assert.equal(distro.modes.get(dir), 0o700);
  assert.deepEqual([gh.command, gh.args, gh.options.cwd], ['gh', [...GH_LOGIN_ARGS], '/home/u']);
  const env = { PATH: DISTRO_PATH, GH_HOST: 'github.com', GH_CONFIG_DIR: dir, GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '', GH_DEBUG: '', DEBUG: '' };
  assert.deepEqual(gh.options.env, env);
  assert.equal(gh.child.stdin.writableEnded, true, 'gh with no terminal and no input asks nothing');
  distro.files.set(`${dir}/hosts.yml`, 'fake-token');
  assert.equal((await place.token()).trim(), 'fake-token');
  assert.deepEqual([distro.execs[0].file, distro.execs[0].args, distro.execs[0].opts], ['gh', ['auth', 'token', '--hostname', 'github.com'], { env, timeout: 10_000 }]);
  await place.removeDir();
  assert.deepEqual([[...distro.files], [...distro.modes]], [[], []]);
});

test('claude runs by its bare name in a pty over wsl.exe; only BROWSER and TERM cross (#1335)', async () => {
  const { distro, deps, ptys } = rig();
  const place = distroClaudePlace(deps);
  await place.prepare();
  place.spawn();
  const [{ file, args, options }] = ptys;
  const opener = String(options.env.BROWSER);
  assert.equal(file, 'wsl.exe');
  assert.deepEqual(args, ['-d', 'Ubuntu', '--exec', 'sh', '-c', CWD_WRAPPER, 'sh', '/home/u', 'env', `PATH=${DISTRO_PATH}`, 'claude', 'setup-token']);
  assert.deepEqual([options.cols, options.rows, options.cwd], [512, 50, 'C:\\home']);
  assert.deepEqual(options.env, { KEEP: 'kept', PATH: 'C:\\bin', BROWSER: opener, TERM: 'xterm-256color', WSLENV: 'BROWSER:TERM' });
  assert.match(opener, new RegExp(`^${LOGINS}/[0-9a-f-]{36}/open-link$`));
  assert.deepEqual([distro.files.get(opener), distro.modes.get(opener)], [OPENER_SCRIPT, 0o700]);
  await place.clear();
  assert.deepEqual([[...distro.files], [...distro.modes]], [[], []]);
});

test('the script keeps its link byte for byte, beside itself (#1335)', async (t) => {
  const script = join(await tempDir(t, 'open-link-'), 'open-link').replaceAll('\\', '/'); // Git's sh.exe takes a path with /
  await writeFile(script, OPENER_SCRIPT);
  await promisify(execFile)(posixShell().shell, [script, LINK]);
  assert.equal(await readFile(`${script}.url`, 'utf8'), LINK);
  await assert.rejects(readFile(`${script}.tmp`), { code: 'ENOENT' });
});

test('the link is answered once it is there and is one https URL; a machine that went away is told (#1335)', async () => {
  const { distro, deps, ptys } = rig();
  const place = distroClaudePlace(deps);
  await place.prepare();
  place.spawn();
  const file = `${ptys[0].options.env.BROWSER}.url`;
  assert.equal(await place.link?.(), undefined, 'not there yet');
  for (const text of ['', 'http://claude.test/a', 'javascript:alert(1)', `${LINK} and more`, `${LINK}\n`, `https://${'a'.repeat(9000)}`]) {
    distro.files.set(file, text);
    assert.equal(await place.link?.(), undefined, text.slice(0, 60));
  }
  distro.files.set(file, LINK);
  assert.equal(await place.link?.(), LINK);
  distro.failing.error = new MachineError('machine wsl:Ubuntu is unavailable: link_closed', { code: MachineError.UNAVAILABLE });
  await assert.rejects(async () => place.link?.(), { code: MachineError.UNAVAILABLE });
});

test('a stopped distro is not woken for a removal; one that fails is logged by claude\'s place and told by gh\'s (#1335)', async () => {
  const stopped = rig(true);
  await distroClaudePlace(stopped.deps).clear();
  await distroGhPlace(stopped.deps).removeDir();
  assert.deepEqual(stopped.distro.calls, []);
  const { distro, deps, lines } = rig();
  distro.failing.error = new Error('busy');
  await distroClaudePlace(deps).clear();
  assert.deepEqual(lines, ['WARN claude account add: its folder on wsl:Ubuntu not removed: busy']);
  await assert.rejects(distroGhPlace(deps).removeDir(), /busy/);
});
