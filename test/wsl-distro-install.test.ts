import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { TOOL_PAGES } from '../src/tool-pages.js';
import type { DistroInstall } from '../src/types.js';
import { INNER_LINE, INSTALL_SCRIPT, installArgv, installsFor, isInstallTool, parseRelease, readRelease } from '../src/wsl/distro-install.js';
import { LOGIN_SHELL } from '../src/wsl/helper-install.js';
import { NO_LOGIN_SHELL } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const ORDER = ['git', 'gh', 'glab', 'node', 'claude', 'codex', 'copilot'];
const WSL2 = '5.15.167.4-microsoft-standard-WSL2\n';
const WSL1 = '4.4.0-19041-Microsoft\n';
const withCommand = (installs: DistroInstall[]): string[] => installs.filter((i) => i.command !== undefined).map((i) => i.tool);

test('Debian and Ubuntu, their ID quoted or not, get a command and a page for each tool, in a fixed order (#1338)', () => {
  for (const id of ['ID=debian', 'ID=ubuntu', 'ID="debian"', 'ID=\'ubuntu\'\r']) {
    const installs = installsFor(parseRelease(`NAME="x"\n${id}\nID_LIKE=other\n${WSL2}`));
    assert.deepEqual(withCommand(installs), ORDER, id);
    assert.deepEqual(installs.map((i) => i.url), ORDER.map((tool) => TOOL_PAGES[tool as keyof typeof TOOL_PAGES]));
  }
});

test('any other distro gets only the pages, one that is only like Debian too (#1338)', () => {
  for (const id of ['ID=fedora', 'ID=kali\nID_LIKE=debian', 'ID_LIKE=debian', 'VERSION_ID=debian', '']) {
    const installs = installsFor(parseRelease(`${id}\n${WSL2}`));
    assert.deepEqual(installs, ORDER.map((tool) => ({ tool, url: TOOL_PAGES[tool as keyof typeof TOOL_PAGES] })), id);
  }
});

test('on WSL 1 node has only its page; an unknown version keeps its command (#1338)', () => {
  assert.deepEqual(parseRelease(`ID=debian\n${WSL1}`), { isApt: true, wslVersion: 1 });
  assert.deepEqual(withCommand(installsFor(parseRelease(`ID=debian\n${WSL1}`))), ORDER.filter((tool) => tool !== 'node'));
  assert.deepEqual(parseRelease('ID=debian\n6.8.0-45-generic\n'), { isApt: true, wslVersion: null });
  assert.deepEqual(withCommand(installsFor(parseRelease('ID=debian\n6.8.0-45-generic\n'))), ORDER);
});

test('the release is read by one cat, bounded; a read that fails is undefined, and gives only the pages (#1338)', async () => {
  const calls: unknown[] = [];
  const read = await readRelease(async (file, args, opts) => { calls.push([file, args, opts?.timeout]); return { stdout: `ID=ubuntu\n${WSL2}` }; });
  assert.deepEqual(read, { isApt: true, wslVersion: 2 });
  assert.deepEqual(calls, [['cat', ['/etc/os-release', '/proc/sys/kernel/osrelease'], 10_000]]);
  assert.equal(await readRelease(async () => { throw new Error('wsl.exe failed'); }), undefined);
  assert.deepEqual(withCommand(installsFor(undefined)), []);
});

test('no line has a backslash, and no command pipes a download into a shell (#1338)', () => {
  const commands = installsFor({ isApt: true, wslVersion: 2 }).map((i) => i.command ?? '');
  for (const line of [...commands, INNER_LINE, INSTALL_SCRIPT]) assert.ok(!line.includes('\\'), line);
  for (const command of commands) assert.doesNotMatch(command, /\|\s*(sudo\s+(-\S+\s+)*)?(ba)?sh\b/, command);
});

test('isInstallTool knows the seven tools and nothing else (#1338)', () => {
  assert.ok(ORDER.every(isInstallTool));
  for (const other of ['id', 'constructor', '', undefined, 7]) assert.equal(isInstallTool(other), false, String(other));
});

test('the command and the prompt are arguments of their own (#1338)', () => {
  assert.deepEqual(installArgv('a command', 'a prompt'), ['sh', '-c', LOGIN_SHELL, 'sh', INNER_LINE, INSTALL_SCRIPT, 'a command', 'a prompt']);
});

// The lines under the host's own login shell, `line` typed at the prompt. The home is a temp folder: no profile of the developer's is read
async function typed(t: TestContext, line: string): Promise<{ code: unknown; out: string }> {
  const home = await tempDir(t, 'install-');
  const [file, ...args] = installArgv('echo "ran $((40 + 2))"; exit 7', 'PROMPT');
  const child = spawn(file!, args, { cwd: home, env: { ...process.env, HOME: home, ZDOTDIR: home } });
  let out = '';
  child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
  child.stderr.resume();
  child.stdin.end(line);
  const [code] = await once(child, 'close');
  return { code, out };
}

test('Enter alone runs the command and keeps its exit code; any text, or no input, runs nothing and exits 130 (#1338)', { skip: NO_LOGIN_SHELL }, async (t) => {
  const shown = 'PROMPT\n\necho "ran $((40 + 2))"; exit 7\n\n';
  assert.deepEqual(await typed(t, '\n'), { code: 7, out: `${shown}ran 42\n` });
  assert.deepEqual(await typed(t, 'no\n'), { code: 130, out: shown });
  assert.deepEqual(await typed(t, ''), { code: 130, out: shown });
});
