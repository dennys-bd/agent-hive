import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Installer } from '../src/editor-install.js';
import { createEditorMachines, type EditorMachines, type EditorMachinesDeps } from '../src/editor-machines.js';
import { serverDef } from '../src/languages.js';
import { type MachineExec, MachineError, type MachineFs, type ReadOptions } from '../src/machine.js';
import { localFs } from '../src/machine-local-fs.js';
import type { Refusal } from '../src/server-tasks.js';
import type { EditorInstallEvent, ServerId } from '../src/types.js';
import type { VersionedMachine } from '../src/wsl/distro-status.js';
import { json, type Rig, rig, settled } from './editor-stubs.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { tempDir } from './temp-dir.js';

const DEBIAN = 'wsl:Debian';
const SERVERS = '/home/u/.config/agent-hive/wsl/editor/servers';
const server = (id: ServerId) => ({ kind: 'server', id }) as const;
const PYRIGHT = server('pyright');
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);
const gone = (): MachineError => new MachineError('machine wsl:Debian is unavailable: link_closed', { code: MachineError.UNAVAILABLE, reason: 'link_closed' });

// The distro's disk (#1346): a temp folder under its / paths, so the Windows lane never joins a C:\ path as a POSIX one
interface Disk { real(path: string): string; calls: string[]; fs: Partial<MachineFs>; lose?: () => void; tool(path: string): Promise<void> }
async function distroDisk(t: TestContext): Promise<Disk> {
  const root = await tempDir(t, 'distro-');
  const calls: string[] = [];
  const real = (path: string): string => join(root, ...path.split('/'));
  const at = (name: string, path: string): string => { calls.push(`${name} ${path}`); return real(path); };
  const disk: Disk = {
    real, calls,
    tool: async (path) => { await mkdir(dirname(real(path)), { recursive: true }); await writeFile(real(path), ''); await chmod(real(path), 0o755); },
    fs: {
      access: (path, mode) => localFs.access(at('access', path), mode),
      stat: (path) => localFs.stat(at('stat', path)),
      readdir: ((path: string) => localFs.readdir(at('readdir', path))) as unknown as MachineFs['readdir'],
      readFile: ((path: string, options: ReadOptions) => localFs.readFile(at('readFile', path), options)) as unknown as MachineFs['readFile'],
      writeFile: (path, data, options) => localFs.writeFile(at('writeFile', path), data, options),
      appendFile: (path, data, options) => localFs.appendFile(at('appendFile', path), data, options),
      mkdir: (path, options) => localFs.mkdir(at('mkdir', path), options),
      rename: (from, to) => localFs.rename(at('rename', from), real(to)),
      rm: async (path, options) => {
        const file = at('rm', path);
        if (disk.lose !== undefined && path.endsWith('.old')) { disk.lose(); throw gone(); } // the link lost at the swap's last call
        await localFs.rm(file, options);
      },
      chmod: (path, mode) => localFs.chmod(at('chmod', path), mode),
    },
  };
  return disk;
}

interface Ran { file: string; args: string[]; env?: NodeJS.ProcessEnv; cwd?: string }
interface Distro { r: Rig; disk: Disk; ran: Ran[]; events: EditorInstallEvent[]; stopped: string[]; editors: EditorMachines; run: { with: MachineExec } }
interface Options { path?: string; tools?: string[]; local?: Partial<EditorMachinesDeps['local']>; check?: EditorMachinesDeps['check']; readTools?: (disk: Disk) => Promise<undefined> }

// npm's own work, on the distro's disk: the package under the prefix it was given
const npm = (disk: Disk): MachineExec => async (_file, args) => {
  const dir = disk.real(`${args[2]}/node_modules/pyright`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), '{"version":"1.2.3"}');
  return { stdout: '' };
};

// The local installer over a temp home, and a Debian whose programs are `run.with`, npm unless a test puts another there
async function distro(t: TestContext, { path = '/usr/bin:/mnt/c/node', tools = ['node', 'npm'], local = {}, check = async () => undefined, readTools }: Options = {}): Promise<Distro> {
  const r = await rig(t, []);
  r.routes.set('/npm/pyright/latest', json({ version: '1.2.3' }));
  const disk = await distroDisk(t);
  for (const name of tools) await disk.tool(`/usr/bin/${name}`);
  const ran: Ran[] = [];
  const run = { with: npm(disk) };
  const exec: MachineExec = (file, args, opts) => { ran.push({ file, args, env: opts?.env, cwd: opts?.cwd }); return run.with(file, args, opts); };
  const machine: VersionedMachine = {
    ...fakeWsl('Debian', { info: { platform: 'linux', arch: 'x64', homedir: '/home/u', path }, fs: disk.fs }), exec,
    ...(readTools === undefined ? {} : { readTools: () => readTools(disk) }),
  };
  const events: EditorInstallEvent[] = [];
  const registries = { npm: `${r.base}/npm`, github: `${r.base}/gh`, goproxy: `${r.base}/go`, openvsx: `${r.base}/ovsx` };
  // what stopServer was asked, and whether the distro's earlier install was still in its place then
  const stopped: string[] = [];
  const stopServer = async (id: ServerId, on: string): Promise<void> => { stopped.push(`${id} on ${on}: ${(await exists(disk.real(`${SERVERS}/${id}/installed.json`))) ? 'installed' : 'none'}`); };
  const editors = createEditorMachines({
    local: { home: r.home, env: () => ({ PATH: '' }), registries, downloads: { allowHttp: true }, ...local },
    machines: { local: fakeMachine(), for: () => machine }, check, onState: (event) => events.push(event), stopServer,
  });
  return { r, disk, ran, events, stopped, editors, run };
}

async function installerAt(d: Distro, machine: string): Promise<Installer> {
  const found = await d.editors.at(machine);
  if (!('act' in found)) assert.fail(JSON.stringify(found)); // on failure only: this computer's installer holds node:path, which is circular
  return found;
}
const done = (d: Distro, id: string): Promise<{ state: EditorInstallEvent['state'] }> => settled({ ...d.r, events: d.events }, id);
const installed = async (d: Distro): Promise<string> => JSON.parse(await readFile(d.disk.real(`${SERVERS}/pyright/installed.json`), 'utf8')).version;
const leftovers = async (d: Distro): Promise<string[]> => (await readdir(d.disk.real(SERVERS))).filter((name) => name.includes('.tmp-'));

test('an npm server installs in the distro: npm runs through its machine, in a temp folder beside the target, with nothing of the host\'s (#1346)', async (t) => {
  const d = await distro(t);
  const debian = await installerAt(d, DEBIAN);
  assert.deepEqual(await debian.act(PYRIGHT, 'install'), { status: 202, state: { state: 'installing' } });
  assert.deepEqual((await done(d, 'pyright')).state, { state: 'installed', version: '1.2.3' });
  assert.equal(d.ran.length, 1);
  const [{ file, args, env }] = d.ran;
  assert.deepEqual([file, args.slice(0, 2)], ['npm', ['install', '--prefix']]);
  assert.match(args[2], /^\/home\/u\/\.config\/agent-hive\/wsl\/editor\/servers\/\.pyright\.tmp-[0-9a-f]{8}$/);
  assert.deepEqual(env, { PATH: '/usr/bin:/home/u/.local/bin', GH_TOKEN: '' }, 'no Windows folder, no lent token, no variable of the daemon');
  assert.equal(await installed(d), '1.2.3');
  assert.deepEqual(await leftovers(d), []);
  assert.equal(await exists(join(d.r.home, 'editor')), false, 'nothing under the host\'s editor folder');
  assert.ok(d.events.length > 0 && d.events.every((event) => event.machine === DEBIAN));
});

test('npm failing in the distro leaves the earlier install, and its stderr is in the log (#1346)', async (t) => {
  const d = await distro(t);
  const debian = await installerAt(d, DEBIAN);
  await debian.act(PYRIGHT, 'install');
  await done(d, 'pyright');
  d.run.with = async () => { throw new MachineError('Command failed: npm install --prefix /x', { code: 1, stderr: 'npm ERR! 404 Not Found\n' }); };
  await debian.act(PYRIGHT, 'update');
  const { state } = await done(d, 'pyright');
  assert.ok(state.state === 'failed' && state.step === 'npm install', JSON.stringify(state));
  assert.deepEqual(state.log.split('\n').slice(-2), ['npm ERR! 404 Not Found', 'npm exited with code 1']);
  assert.equal(await installed(d), '1.2.3');
  assert.deepEqual(await leftovers(d), []);
});

test('requires reads the distro\'s PATH: a Windows npm is not the distro\'s, unzip counts, dart is the distro\'s own (#1346)', async (t) => {
  const d = await distro(t, { tools: ['node', 'dart'] });
  await d.disk.tool('/mnt/c/node/npm');
  d.run.with = async () => ({ stdout: 'Dart SDK version: 3.5.4 (stable)\n' });
  const servers = await (await installerAt(d, DEBIAN)).servers();
  assert.deepEqual([servers.pyright, servers.clangd, servers.tflint, servers['rust-analyzer'], servers.gopls],
    ['npm', 'unzip', 'unzip', 'gzip', 'go'].map((tool) => ({ state: 'requires', tool })));
  assert.deepEqual(servers.dart, { state: 'installed', version: '3.5.4' });
  const local = await (await installerAt(d, 'local')).servers();
  assert.deepEqual([local.pyright, local.dart], [{ state: 'requires', tool: 'node' }, { state: 'requires', tool: 'dart' }], 'this computer answers for itself');
});

test('a .gz asset crosses to the distro in batches, byte for byte, and its gzip leaves the binary executable at its launch path (#1346)', async (t) => {
  const d = await distro(t, { tools: ['gzip'] });
  const binary = randomBytes(3 * 1024 * 1024); // random, so its gzip is as large
  const asset = 'taplo-linux-x86_64.gz';
  d.r.routes.set('/gh/repos/tamasfe/taplo/releases/latest', json({ tag_name: '0.10.0', assets: [{ name: asset, browser_download_url: `${d.r.base}/dl/taplo` }] }));
  d.r.routes.set('/dl/taplo', (res) => { res.writeHead(200); res.end(gzipSync(binary)); });
  d.run.with = async (_file, args, opts) => {
    const file = d.disk.real(`${opts?.cwd}/${args[1]}`);
    await writeFile(file.slice(0, -'.gz'.length), gunzipSync(await readFile(file)));
    await rm(file);
    return { stdout: '' };
  };
  await (await installerAt(d, DEBIAN)).act(server('taplo'), 'install');
  assert.deepEqual((await done(d, 'taplo')).state, { state: 'installed', version: '0.10.0' });
  assert.deepEqual(d.ran.map(({ file, args }) => [file, ...args]), [['gzip', '-d', asset]]);
  const appends = d.disk.calls.filter((call) => call.startsWith('appendFile '));
  assert.ok(appends.length >= 3 && appends.length <= 4, `${appends.length} batches`);
  assert.ok((await readFile(d.disk.real(`${SERVERS}/taplo/bin/taplo`))).equals(binary));
  assert.ok(d.disk.calls.some((call) => /^chmod .*\/bin\/taplo$/.test(call)));
});

test('a machine the check refuses, or one that does not answer, is refused before an installer exists (#1346)', async (t) => {
  const stopped: Refusal = { status: 409, message: 'Debian is stopped', code: MachineError.UNAVAILABLE, machine: DEBIAN, reason: 'stopped' };
  const d = await distro(t, { check: async () => stopped });
  assert.equal(await d.editors.at(DEBIAN), stopped);
  assert.deepEqual([d.disk.calls, d.ran], [[], []], 'nothing reached the distro');
  const down = await distro(t);
  down.disk.fs.stat = async () => { throw gone(); };
  const machine = fakeWsl('Debian', { fs: down.disk.fs });
  const editors = createEditorMachines({ local: { home: down.r.home }, machines: { local: fakeMachine(), for: () => machine }, check: async () => undefined, onState: () => undefined, stopServer: async () => undefined });
  assert.deepEqual(await editors.at(DEBIAN), { status: 409, message: gone().message, code: MachineError.UNAVAILABLE, machine: DEBIAN, reason: 'link_closed' });
});

test('a link lost during a step ends in failed, and the distro is not called again (#1346)', async (t) => {
  const d = await distro(t);
  let callsAtLoss = -1;
  d.run.with = async () => { callsAtLoss = d.disk.calls.length; throw gone(); };
  await (await installerAt(d, DEBIAN)).act(PYRIGHT, 'install');
  const { state } = await done(d, 'pyright');
  assert.ok(state.state === 'failed' && state.log.endsWith(gone().message), JSON.stringify(state));
  assert.deepEqual([d.disk.calls.length, d.ran.length], [callsAtLoss, 1]);
  d.run.with = npm(d.disk);
  await (await installerAt(d, DEBIAN)).act(PYRIGHT, 'install');
  assert.equal((await done(d, 'pyright')).state.state, 'installed');
  assert.deepEqual(await leftovers(d), [], 'the next install took the cut one\'s folder away');
});

test('cancel stops the distro\'s program and leaves nothing (#1346)', async (t) => {
  const d = await distro(t);
  let started = (): void => undefined;
  const running = new Promise<void>((resolve) => { started = resolve; });
  d.run.with = (_file, _args, opts) => new Promise((_resolve, reject) => {
    opts?.signal?.addEventListener('abort', () => reject(new MachineError('cancelled', { code: 'ABORT_ERR' })));
    started();
  });
  const debian = await installerAt(d, DEBIAN);
  await debian.act(PYRIGHT, 'install');
  await running;
  await debian.act(PYRIGHT, 'cancel');
  assert.deepEqual((await done(d, 'pyright')).state, { state: 'absent' });
  assert.deepEqual(await leftovers(d), []);
});

test('recheck reads the distro\'s tools again before it looks (#1346)', async (t) => {
  const d = await distro(t, { tools: ['node'], readTools: async (disk) => { await disk.tool('/usr/bin/npm'); return undefined; } });
  const debian = await installerAt(d, DEBIAN);
  assert.deepEqual((await debian.servers()).pyright, { state: 'requires', tool: 'npm' });
  assert.deepEqual(await debian.act(PYRIGHT, 'recheck'), { status: 200, state: { state: 'absent' } });
});

test('on a Windows without Git a distro\'s install works while this computer\'s is refused (#1346)', async (t) => {
  const d = await distro(t, { local: { refusal: (target) => `${target.id} needs Git for Windows` } });
  assert.deepEqual(await (await installerAt(d, 'local')).act(PYRIGHT, 'install'), { status: 409, message: 'pyright needs Git for Windows' });
  await (await installerAt(d, DEBIAN)).act(PYRIGHT, 'install');
  assert.equal((await done(d, 'pyright')).state.state, 'installed');
});

test('a link lost once the new folder is in place ends installed, and the distro is not called again (#1346)', async (t) => {
  const d = await distro(t);
  const debian = await installerAt(d, DEBIAN);
  await debian.act(PYRIGHT, 'install');
  await done(d, 'pyright');
  let callsAtLoss = -1;
  d.disk.lose = () => { callsAtLoss = d.disk.calls.length; };
  await debian.act(PYRIGHT, 'update');
  assert.deepEqual((await done(d, 'pyright')).state, { state: 'installed', version: '1.2.3' });
  assert.equal(d.disk.calls.length, callsAtLoss);
});

test('a cancel that meets a lost link reads absent, from memory (#1346)', async (t) => {
  const d = await distro(t);
  const debian = await installerAt(d, DEBIAN);
  let callsAtLoss = -1;
  d.run.with = async () => { await debian.act(PYRIGHT, 'cancel'); callsAtLoss = d.disk.calls.length; throw gone(); };
  await debian.act(PYRIGHT, 'install');
  assert.deepEqual((await done(d, 'pyright')).state, { state: 'absent' });
  assert.equal(d.disk.calls.length, callsAtLoss);
});

test('an update in a distro stops that server there before its folder is swapped (#1347)', async (t) => {
  const d = await distro(t);
  const debian = await installerAt(d, DEBIAN);
  await debian.act(PYRIGHT, 'install');
  await done(d, 'pyright');
  await debian.act(PYRIGHT, 'update');
  assert.equal((await done(d, 'pyright')).state.state, 'installed');
  assert.deepEqual(d.stopped, ['pyright on wsl:Debian: none', 'pyright on wsl:Debian: installed']);
});

test('an install on this computer stops its own server, never a distro\'s (#1347)', async (t) => {
  const d = await distro(t);
  const asset = serverDef('taplo').asset?.('0.10.0', process.arch === 'arm64' ? 'arm64' : 'x64', process.platform);
  d.r.routes.set('/gh/repos/tamasfe/taplo/releases/latest', json({ tag_name: '0.10.0', assets: [{ name: asset, browser_download_url: `${d.r.base}/dl/taplo` }] }));
  d.r.routes.set('/dl/taplo', (res) => { res.writeHead(200); res.end(gzipSync('a binary')); });
  await (await installerAt(d, 'local')).act(server('taplo'), 'install');
  assert.deepEqual((await done(d, 'taplo')).state, { state: 'installed', version: '0.10.0' });
  assert.deepEqual(d.stopped, ['taplo on local: none']);
});
