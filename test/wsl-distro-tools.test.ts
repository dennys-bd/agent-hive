import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { distroDirs } from '../src/agents.js';
import { INNER_LINE, KEEP_LINE, parseDistroTools, readDistroTools, TOOLS_SCRIPT } from '../src/wsl/distro-tools.js';
import { wslExec } from '../src/wsl/wsl-exe.js';
import { DISTRO, fakeWslDeps, ownPath, standIns } from './fake-distro.js';
import { tempDir } from './temp-dir.js';

test('the read finds each command on the login shell\'s PATH and in ~/.local/bin, with the first line of its version (#1324)', async (t) => {
  const home = await tempDir(t, 'wsl-tools-');
  await ownPath(home);
  await standIns(home, { git: 'git version 2.43.0', node: 'v20.19.0', gh: '' });
  await standIns(home, { claude: '2.1.334 (Claude Code)' }, '.local/bin');
  const read = await readDistroTools(wslExec(fakeWslDeps(home), DISTRO));
  assert.deepEqual(read?.tools, [
    { tool: 'git', available: true, version: 'git version 2.43.0' },
    { tool: 'gh', available: true }, // its --version fails, and its file is there
    { tool: 'glab', available: false },
    { tool: 'node', available: true, version: 'v20.19.0' },
  ]);
  assert.deepEqual(read?.agents, [{ agent: 'claude', available: true, version: '2.1.334 (Claude Code)' }, { agent: 'codex', available: false }, { agent: 'copilot', available: false }]);
});

test('a relative PATH entry and a folder named as a command are no tool (#1324)', async (t) => {
  const home = await tempDir(t, 'wsl-tools-');
  await ownPath(home, 'bin:.:$HOME/bin');
  await mkdir(join(home, 'bin', 'glab'), { recursive: true });
  const read = await readDistroTools(wslExec(fakeWslDeps(home), DISTRO));
  assert.deepEqual(read?.tools.map((tool) => tool.available), [false, false, false, false]);
});

test('the script searches the folders agentsOnPath does: no Windows drive and no relative entry (#1324)', async (t) => {
  const home = await tempDir(t, 'wsl-tools-');
  const dirs = ['/usr/bin', '/mnt/c', '/mnt/c/npm', '/mnt/D/x', '/mnt/data/bin', '/mnt', 'bin', '.', ''];
  const line = `${KEEP_LINE} for d in "$@"; do if keep "$d"; then echo "$d"; fi; done`;
  const { stdout } = await wslExec(fakeWslDeps(home), DISTRO)('sh', ['-c', line, 'sh', ...dirs]);
  assert.deepEqual([...stdout.split(/\r?\n/).filter(Boolean), '/home/u/.local/bin'], distroDirs(dirs.join(':'), '/home/u'));
});

test('parseDistroTools: no end mark is no read at all; the Windows drives\' folders go last in path (#1324)', () => {
  const lines = ['path=/mnt/c/npm:/usr/bin:bin', 'home=/home/u', 'git=git version 2.43.0'];
  assert.equal(parseDistroTools(lines.join('\n')), undefined);
  assert.equal(parseDistroTools(''), undefined);
  assert.equal(parseDistroTools('end=\n'), undefined, 'a foreign answer');
  const read = parseDistroTools([...lines, 'end=', ''].join('\n'));
  assert.equal(read?.path, '/usr/bin:/home/u/.local/bin:/mnt/c/npm');
  assert.deepEqual(read?.tools[0], { tool: 'git', available: true, version: 'git version 2.43.0' });
});

test('a call that fails is no read, never a list of missing tools (#1324)', async () => {
  assert.equal(await readDistroTools(async () => { throw new Error('wsl.exe failed'); }), undefined);
});

test('the read\'s lines have no backslash, which Git for Windows\' sh.exe would collapse (#1324)', () => {
  for (const line of [INNER_LINE, TOOLS_SCRIPT]) assert.ok(!line.includes('\\'), line);
});
