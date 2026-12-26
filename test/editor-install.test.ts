import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { editorDir, HOST_DISK, type InstallDisk, type InstallerDeps, type StepExec } from '../src/editor-install.js';
import { serverDef } from '../src/languages.js';
import { json, rig, settled, writeStub } from './editor-stubs.js';

const execFileAsync = promisify(execFile);

const PYRIGHT = { kind: 'server', id: 'pyright' } as const;
const GOPLS = { kind: 'server', id: 'gopls' } as const;
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

test('an npm server installs into its own folder with installed.json; the listing shows it with the latest version (#780)', async (t) => {
  const r = await rig(t);
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  assert.deepEqual(await r.installer.act(PYRIGHT, 'install'), { status: 202, state: { state: 'installing' } }, 'an npm install cannot measure itself: no percent');
  assert.deepEqual((await settled(r, 'pyright')).state, { state: 'installed', version: '1.2.3' });
  assert.deepEqual(r.events.filter((e) => e.state.state === 'installing').filter((e) => 'percent' in e.state), []);
  const dir = editorDir(r.home, PYRIGHT);
  assert.equal(JSON.parse(await readFile(join(dir, 'installed.json'), 'utf8')).version, '1.2.3');
  assert.ok(await exists(join(dir, 'node_modules', 'pyright', 'package.json')));
  r.routes.set('/npm/pyright/latest', json({ version: '1.3.0' }));
  assert.deepEqual((await r.installer.installs()).servers.pyright, { state: 'installed', version: '1.2.3', latest: '1.3.0' });
});

test('the folder appears only after success; a second install while one runs is a 409 (#780)', async (t) => {
  const r = await rig(t);
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await writeStub(r.bin, 'npm', 'setTimeout(() => process.exit(1), 400);\n');
  await r.installer.act(PYRIGHT, 'install');
  assert.equal((await r.installer.act(PYRIGHT, 'install')).status, 409);
  assert.equal(await exists(editorDir(r.home, PYRIGHT)), false);
  await settled(r, 'pyright');
});

test('a failure keeps the previous install, says where it stopped, and fills the log with the error last (#780)', async (t) => {
  const r = await rig(t);
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await r.installer.act(PYRIGHT, 'install');
  await settled(r, 'pyright');
  await writeStub(r.bin, 'npm', 'process.stderr.write("npm ERR! 404 Not Found\\n");\nprocess.exit(1);\n');
  r.routes.set('/npm/pyright/latest', json({ version: '1.3.0' }));
  await r.installer.act(PYRIGHT, 'update');
  const { state } = await settled(r, 'pyright');
  assert.ok(state.state === 'failed');
  assert.deepEqual([state.version, state.step], ['1.3.0', 'npm install']);
  assert.match(state.log, /npm ERR! 404 Not Found/);
  assert.equal(state.log.split('\n').at(-1), 'npm exited with code 1');
  assert.equal(JSON.parse(await readFile(join(editorDir(r.home, PYRIGHT), 'installed.json'), 'utf8')).version, '1.2.3');
});

test('a tool missing from PATH is the requires state, before anything starts; recheck looks again (#780)', async (t) => {
  const r = await rig(t, []);
  assert.deepEqual(await r.installer.act(PYRIGHT, 'install'), { status: 200, state: { state: 'requires', tool: 'node' } });
  assert.deepEqual((await r.installer.installs()).servers.gopls, { state: 'requires', tool: 'go' });
  await writeStub(r.bin, 'node', '');
  await writeStub(r.bin, 'npm', '');
  assert.deepEqual(await r.installer.act(PYRIGHT, 'recheck'), { status: 200, state: { state: 'absent' } });
});

test('a toolchain server installs with go into GOBIN; its version is the proxy\'s, without its v (#780)', async (t) => {
  const r = await rig(t);
  r.routes.set('/go/golang.org/x/tools/gopls/@latest', json({ Version: 'v0.20.0' }));
  await r.installer.act(GOPLS, 'install');
  assert.deepEqual((await settled(r, 'gopls')).state, { state: 'installed', version: '0.20.0' });
  assert.ok(await exists(serverDef('gopls').launch({ dir: editorDir(r.home, GOPLS), arch: 'arm64', platform: process.platform, version: '' }, 'gopls').command));
});

test('cancel stops the step, removes the temp folder and leaves the prior state; remove deletes the folder (#780)', async (t) => {
  const r = await rig(t);
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await writeStub(r.bin, 'npm', 'setTimeout(() => {}, 5000);\n');
  await r.installer.act(PYRIGHT, 'install');
  await new Promise((resolve) => setTimeout(resolve, 100));
  await r.installer.act(PYRIGHT, 'cancel');
  assert.deepEqual((await settled(r, 'pyright')).state, { state: 'absent' });
  const parent = dirname(editorDir(r.home, PYRIGHT));
  assert.deepEqual((await readdir(parent).catch(() => [])).filter((name) => name.includes('.tmp-')), []);
  await r.installer.act(GOPLS, 'remove');
  assert.equal(await exists(editorDir(r.home, GOPLS)), false);
});

test('an update stops the item\'s running processes before the old folder moves (#780)', async (t) => {
  const order: string[] = [];
  let beforeSwap: () => Promise<void> = () => Promise.resolve();
  const r = await rig(t, undefined, { beforeSwap: () => beforeSwap() });
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await r.installer.act(PYRIGHT, 'install');
  await settled(r, 'pyright');
  beforeSwap = async () => { order.push(`stopped, old install ${(await exists(join(editorDir(r.home, PYRIGHT), 'installed.json'))) ? 'still there' : 'gone'}`); };
  r.routes.set('/npm/pyright/latest', json({ version: '1.3.0' }));
  await r.installer.act(PYRIGHT, 'update');
  await settled(r, 'pyright');
  assert.deepEqual(order, ['stopped, old install still there']);
});

const DART = { kind: 'server', id: 'dart' } as const;

test('a system server installs nothing: it requires its tool until the tool is on PATH, then reads installed at the version it prints; install and update are 409 (#782)', async (t) => {
  const r = await rig(t, []);
  assert.deepEqual((await r.installer.installs()).servers.dart, { state: 'requires', tool: 'dart' });
  await writeStub(r.bin, 'dart', 'console.log(\'Dart SDK version: 3.5.4 (stable) (Tue Oct 1 2025) on "macos_arm64"\');\n');
  if (process.platform !== 'win32') await execFileAsync(join(r.bin, 'dart'), ['--version']); // macOS scans a new script on its first run, longer than the version cap under load
  assert.deepEqual(await r.installer.act(DART, 'recheck'), { status: 200, state: { state: 'installed', version: '3.5.4' } });
  assert.deepEqual((await r.installer.installs()).servers.dart, { state: 'installed', version: '3.5.4' });
  assert.deepEqual(await r.installer.act(DART, 'install'), { status: 409, message: 'dart comes with its SDK: nothing to install' });
  assert.equal((await r.installer.act(DART, 'update')).status, 409);
});

const COMSPEC = 'C:\\Windows\\System32\\cmd.exe';
// A Windows disk of these files, case-insensitive as NTFS is
const onDisk = (...files: string[]) => (file: string): boolean => files.some((f) => f.toLowerCase() === file.toLowerCase());
interface Call { file: string; args: readonly string[]; windowsVerbatimArguments: boolean; env: NodeJS.ProcessEnv }
// execFile faked: it records what it was asked to start, and that program exits 1
const recorder = (): { calls: Call[]; execFile: StepExec['execFile'] } => {
  const calls: Call[] = [];
  return {
    calls,
    execFile: (file, args, options, done) => {
      calls.push({ file, args, windowsVerbatimArguments: options.windowsVerbatimArguments, env: options.env });
      done(Object.assign(new Error('exit'), { code: 1 }), '', '');
    },
  };
};
const onWin32 = (exec: StepExec): Partial<InstallerDeps> => ({ platform: 'win32', env: () => ({ PATH: 'C:\\node', ComSpec: COMSPEC }), exec });

test('on win32 a step runs what the resolver answers: npm is C:\\node\\npm.cmd, started by cmd.exe with verbatim arguments, never a bare npm (#635)', async (t) => {
  const { calls, execFile } = recorder();
  const r = await rig(t, [], onWin32({ execFile, isFile: onDisk('C:\\node\\node.exe', 'C:\\node\\npm.cmd') }));
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await r.installer.act(PYRIGHT, 'install');
  const { state } = await settled(r, 'pyright');
  assert.ok(state.state === 'failed' && state.step === 'npm install', JSON.stringify(state));
  assert.equal(state.log.split('\n').at(-1), 'npm exited with code 1');
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].file, calls[0].args.slice(0, 4), calls[0].windowsVerbatimArguments], [COMSPEC, ['/d', '/s', '/v:off', '/c'], true]);
  assert.match(calls[0].args[4], /^""C:\\node\\npm\.cmd" "install" "--prefix" /);
  assert.equal(calls[0].env.NoDefaultCurrentDirectoryInExePath, '1', 'npm.cmd\'s bare node never resolves in the cwd (#633)');
});

test('on win32 a .zip is unpacked by Windows\' own tar.exe, from inside the temp folder with a bare name, never by Git\'s unzip (#635)', async (t) => {
  const { calls, execFile } = recorder();
  const tar = 'C:\\Windows\\System32\\tar.exe';
  const r = await rig(t, [], { platform: 'win32', env: () => ({ PATH: 'C:\\node', SystemRoot: 'C:\\Windows' }), exec: { execFile, isFile: onDisk(tar) } });
  r.routes.set('/gh/repos/terraform-linters/tflint/releases/latest', json({ tag_name: 'v0.59.1', assets: [{ name: 'tflint_windows_amd64.zip', browser_download_url: `${r.base}/dl/tflint` }] }));
  r.routes.set('/dl/tflint', (res) => { res.writeHead(200); res.end('zip'); });
  await r.installer.act({ kind: 'server', id: 'tflint' }, 'install');
  const { state } = await settled(r, 'tflint');
  assert.ok(state.state === 'failed' && state.step === `${tar} -xf`, JSON.stringify(state));
  assert.deepEqual(calls.map((call) => [call.file, call.args]), [[tar, ['-xf', 'tflint_windows_amd64.zip', '-C', '.']]]);
});

test('on win32 a syntax package installs with System32\'s tar.exe alone on the disk: listed, its manifest read, its files extracted (#1349)', async (t) => {
  const tar = 'C:\\Windows\\System32\\tar.exe';
  const manifest = 'extension/package.json';
  const grammar = 'extension/syntaxes/go.json';
  const answers: Record<string, string> = {
    '-tf': `${manifest}\r\n${grammar}\r\nextension/main.js\r\n`,
    '-xOf': JSON.stringify({ contributes: { grammars: [{ language: 'go', scopeName: 'source.go', path: './syntaxes/go.json' }] } }),
  };
  const calls: [string, readonly string[]][] = [];
  const execFile: StepExec['execFile'] = (file, args, _options, done) => { calls.push([file, args]); done(null, answers[args[0]] ?? '', ''); };
  const r = await rig(t, [], { platform: 'win32', env: () => ({ PATH: 'C:\\node', SystemRoot: 'C:\\Windows' }), exec: { execFile, isFile: onDisk(tar) } });
  r.routes.set('/ovsx/vscode/go/latest', json({ version: '1.95.0', files: { download: `${r.base}/dl/go.vsix` } }));
  r.routes.set('/dl/go.vsix', (res) => { res.writeHead(200); res.end('vsix'); });
  await r.installer.act({ kind: 'syntax', id: 'vscode.go' }, 'install');
  assert.deepEqual((await settled(r, 'vscode.go')).state, { state: 'installed', version: '1.95.0' });
  assert.deepEqual(calls, [
    [tar, ['-tf', 'package.vsix']],
    [tar, ['-xOf', 'package.vsix', manifest]],
    [tar, ['-xf', 'package.vsix', '-C', '.', manifest, grammar]],
  ]);
});

test('an install or update the machine cannot run is refused before it starts: no event, no registry asked, the installed item stays; remove works (#1320)', async (t) => {
  let line: string | undefined;
  const r = await rig(t, undefined, { refusal: (target) => (line === undefined ? undefined : `${target.id} ${line}`) });
  let asked = 0;
  r.routes.set('/npm/pyright/latest', (res) => { asked += 1; json({ version: '1.2.3' })(res); });
  await r.installer.act(PYRIGHT, 'install');
  await settled(r, 'pyright');
  const before = [r.events.length, asked];
  line = 'needs Git for Windows';
  for (const action of ['install', 'update'] as const) assert.deepEqual(await r.installer.act(PYRIGHT, action), { status: 409, message: 'pyright needs Git for Windows' }, action);
  assert.deepEqual([r.events.length, asked], before);
  assert.equal((await r.installer.installs()).servers.pyright.state, 'installed');
  assert.deepEqual(await r.installer.act(PYRIGHT, 'remove'), { status: 200, state: { state: 'absent' } });
});

const versionOf = async (home: string): Promise<string> => JSON.parse(await readFile(join(editorDir(home, PYRIGHT), 'installed.json'), 'utf8')).version;
const leftoversOf = async (home: string): Promise<string[]> => (await readdir(dirname(editorDir(home, PYRIGHT)))).filter((name) => name.includes('.tmp-'));

test('an update whose folder cannot take the place puts the earlier install back (#1346)', async (t) => {
  let isBroken = false;
  const disk: InstallDisk = {
    ...HOST_DISK,
    rename: async (from, to) => {
      if (isBroken && to.endsWith('pyright') && !from.endsWith('.old')) throw new Error('no room');
      await HOST_DISK.rename(from, to);
    },
  };
  const r = await rig(t, undefined, { disk });
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await r.installer.act(PYRIGHT, 'install');
  await settled(r, 'pyright');
  isBroken = true;
  await r.installer.act(PYRIGHT, 'update');
  const { state } = await settled(r, 'pyright');
  assert.ok(state.state === 'failed' && state.step === 'move' && state.log.endsWith('no room'), JSON.stringify(state));
  assert.equal(await versionOf(r.home), '1.2.3');
  assert.deepEqual(await leftoversOf(r.home), []);
});

test('an install first settles what a cut one left: the old folder comes back when the item has none, the rest goes (#1346)', async (t) => {
  const r = await rig(t);
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await r.installer.act(PYRIGHT, 'install');
  await settled(r, 'pyright');
  const dir = editorDir(r.home, PYRIGHT);
  await rename(dir, join(dirname(dir), '.pyright.tmp-0a.old')); // cut between the swap's two renames
  await mkdir(join(dirname(dir), '.pyright.tmp-0b'));
  await writeStub(r.bin, 'npm', 'process.exit(1);\n');
  await r.installer.act(PYRIGHT, 'install');
  assert.equal((await settled(r, 'pyright')).state.state, 'failed');
  assert.equal(await versionOf(r.home), '1.2.3', 'the earlier install is back, though this one failed');
  assert.deepEqual(await leftoversOf(r.home), []);
});

test('remove takes a cut install\'s old folder too, so nothing brings the item back (#1346)', async (t) => {
  const r = await rig(t);
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await r.installer.act(PYRIGHT, 'install');
  await settled(r, 'pyright');
  const dir = editorDir(r.home, PYRIGHT);
  await rename(dir, join(dirname(dir), '.pyright.tmp-0a.old'));
  assert.deepEqual(await r.installer.act(PYRIGHT, 'remove'), { status: 200, state: { state: 'absent' } });
  assert.deepEqual(await readdir(dirname(dir)), []);
});

test('a failure is told even when the temp folder cannot be removed (#1346)', async (t) => {
  const disk: InstallDisk = { ...HOST_DISK, rm: async () => { throw new Error('busy'); } };
  const r = await rig(t, undefined, { disk });
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await writeStub(r.bin, 'npm', 'process.exit(1);\n');
  await r.installer.act(PYRIGHT, 'install');
  const { state } = await settled(r, 'pyright');
  assert.ok(state.state === 'failed' && state.log.endsWith('npm exited with code 1'), JSON.stringify(state));
});

test('a machine that unpacks with its own tools requires them before a download; the host does not (#1346)', async (t) => {
  const own = await rig(t, [], { platform: 'linux', arch: 'x64', usesOwnTools: true });
  const toolOf = async (id: 'clangd' | 'ruff' | 'taplo') => (await own.installer.act({ kind: 'server', id }, 'recheck') as { state: unknown }).state;
  assert.deepEqual([await toolOf('clangd'), await toolOf('ruff'), await toolOf('taplo')],
    ['unzip', 'tar', 'gzip'].map((tool) => ({ state: 'requires', tool })));
  const host = await rig(t, [], { platform: 'linux', arch: 'x64' });
  assert.deepEqual(await host.installer.act({ kind: 'server', id: 'clangd' }, 'recheck'), { status: 200, state: { state: 'absent' } });
});

test('servers lists the servers alone (#1346)', async (t) => {
  const r = await rig(t, []);
  assert.deepEqual(await r.installer.servers(), (await r.installer.installs()).servers);
});

// A home whose pyright is installed, over `disk`
async function withPyright(t: TestContext, disk: InstallDisk = HOST_DISK) {
  const r = await rig(t, undefined, { disk });
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  await r.installer.act(PYRIGHT, 'install');
  await settled(r, 'pyright');
  return r;
}

test('remove waits for the job it cancels, so a swap under way never brings the item back (#1346)', async (t) => {
  let removing: Promise<unknown> | undefined;
  let isUpdating = false;
  const disk: InstallDisk = {
    ...HOST_DISK,
    rename: async (from, to) => {
      if (isUpdating && to.endsWith('.old')) { removing = r.installer.act(PYRIGHT, 'remove'); await new Promise((resolve) => setTimeout(resolve, 100)); } // the click lands inside the swap
      await HOST_DISK.rename(from, to);
    },
  };
  const r = await withPyright(t, disk);
  isUpdating = true;
  await r.installer.act(PYRIGHT, 'update');
  await settled(r, 'pyright');
  assert.deepEqual(await removing, { status: 200, state: { state: 'absent' } });
  assert.deepEqual(await readdir(dirname(editorDir(r.home, PYRIGHT))), []);
});

test('an update whose old folder stays is installed, and that folder blocks neither an install nor a remove, nor comes back (#1346)', async (t) => {
  let isLocked = true;
  const disk: InstallDisk = { ...HOST_DISK, rm: async (path, options) => { if (isLocked && String(path).endsWith('.old')) throw new Error('locked'); await HOST_DISK.rm(path, options); } };
  const r = await withPyright(t, disk);
  for (let update = 0; update < 2; update += 1) {
    await r.installer.act(PYRIGHT, 'update');
    assert.deepEqual((await settled(r, 'pyright')).state, { state: 'installed', version: '1.2.3' });
  }
  assert.deepEqual(await r.installer.act(PYRIGHT, 'remove'), { status: 200, state: { state: 'absent' } });
  assert.equal((await leftoversOf(r.home)).length, 2);
  await writeStub(r.bin, 'npm', 'process.exit(1);\n');
  await r.installer.act(PYRIGHT, 'install');
  await settled(r, 'pyright');
  await assert.rejects(versionOf(r.home), { code: 'ENOENT' }, 'the removed item stays removed though the install failed');
  isLocked = false;
  await r.installer.act(PYRIGHT, 'remove');
  assert.deepEqual(await leftoversOf(r.home), []);
});

test('an install asked for while the item is being removed is refused, never cut by the removal (#1346)', async (t) => {
  let second: Promise<unknown> | undefined;
  const disk: InstallDisk = { ...HOST_DISK, rm: async (path, options) => { if (isRemoving) second ??= r.installer.act(PYRIGHT, 'install'); await HOST_DISK.rm(path, options); } };
  let isRemoving = false;
  const r = await withPyright(t, disk);
  isRemoving = true;
  assert.deepEqual(await r.installer.act(PYRIGHT, 'remove'), { status: 200, state: { state: 'absent' } });
  assert.deepEqual(await second, { status: 409, message: 'pyright is already installing' });
});
