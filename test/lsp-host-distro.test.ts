// The editor's language servers in a WSL distro (#1347): the LSP host over a distro's machine, its disk in memory with POSIX paths on every
// OS. What the host starts is recorded, and the stub server runs on this computer in its place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { localActivityId } from '../src/activities.js';
import { parseConfig } from '../src/config.js';
import { createConsoleStore } from '../src/console.js';
import { editorDir } from '../src/editor-install.js';
import { createLspHost, type LspHost } from '../src/lsp-host.js';
import type { Machine } from '../src/machine.js';
import { unavailableMachine } from '../src/machines.js';
import { initialState } from '../src/orchestrator.js';
import type { ServerId, State } from '../src/types.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { combConfig, LOCAL_STAGES, workspacesAt } from './fakes.js';
import { withLocal } from './fixtures/work.js';
import { catalog, FakeSocket, LSP_STUB, until } from './lsp-helpers.js';
import { installRecord, memoryDisk } from './memory-disk.js';
import { type AfterHost, tempDir } from './temp-dir.js';

const HIVE = '/home/u/.config/agent-hive/wsl';
const ROOT = '/srv/repo'; // the real path of every workspace's folder: two distros can hold the same one
const PYRIGHT = ['pyright', 'pyright-langserver'] as const;
const NODE = '/usr/bin/node';

interface Started { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }
interface Distro { machine: Machine; started: Started[] }

// A distro with `files` executable and `servers` installed by the Hive, its PATH holding a Windows folder as WSL's does
function distro(name: string, files: string[], servers: ServerId[]): Distro {
  const here = fakeMachine();
  const started: Started[] = [];
  const disk = memoryDisk(Object.fromEntries([...files.map((file): [string, string] => [file, '']), ...servers.map((id) => installRecord(HIVE, id))]));
  const machine = fakeWsl(name, {
    info: { platform: 'linux', arch: 'x64', homedir: '/home/u', path: '/usr/bin:/mnt/c/nodejs' }, fs: { ...disk.fs, realpath: async () => ROOT },
  });
  const run: Machine['process'] = (command, args, { cwd, env }) => {
    started.push({ command, args, cwd, env });
    return here.process(process.execPath, [LSP_STUB], { cwd: dirname(LSP_STUB), env: process.env });
  };
  return { started, machine: { ...machine, process: run } };
}

interface Host { lsp: LspHost; home: string; logged: string[]; store: ReturnType<typeof createConsoleStore> }

// One workspace per machine, named by the key, each with its local activity; `env` is every workspace's
async function host(t: AfterHost, machines: Record<string, Machine>, env: Record<string, string> = {}): Promise<Host> {
  const home = await tempDir(t, 'lsp-distro-');
  const workspaces = Object.entries(machines).map(([name, { id }]) => ({ ...workspacesAt(`/home/u/${name}`)[0], name, machine: id, env }));
  const config = parseConfig(combConfig({ stages: LOCAL_STAGES, workspaces }));
  const local = Object.keys(machines).reduce((state, name) => withLocal(state, name), initialState(0));
  const state: State = { ...local, activities: local.activities.map((a) => ({ ...a, machine: machines[a.workspace].id })) };
  const store = createConsoleStore(() => 5000);
  const logged: string[] = [];
  const lsp = createLspHost({
    home, consoleStore: store, live: () => ({ config, state }), schemas: catalog({ associations: [] }), log: { error: (line) => logged.push(line) },
    machineFor: ({ machine }) => Object.values(machines).find((m) => m.id === machine) ?? assert.fail(`no machine ${machine}`),
    env: { PATH: dirname(process.execPath), KEPT: 'yes', HIVE_SECRET: 's' },
  });
  t.after(() => lsp.stopAll());
  return { lsp, home, logged, store };
}

async function attached(lsp: LspHost, workspace: string, [server, binary]: readonly [string, string] = PYRIGHT): Promise<FakeSocket> {
  const socket = new FakeSocket();
  await lsp.attach(socket, localActivityId(workspace), server, binary);
  return socket;
}
const asked = async (socket: FakeSocket, id: number, method: string): Promise<Record<string, unknown>> => {
  socket.fromPage({ jsonrpc: '2.0', id, method, params: {} });
  await until(() => socket.sent.some((m) => m.id === id));
  return socket.sent.find((m) => m.id === id)?.result as Record<string, unknown>;
};

test('a server installed in the distro starts through its machine: its path under the Hive\'s folder there, the folder\'s real path, nothing of the daemon\'s env (#1347)', async (t) => {
  const { machine, started } = distro('X', [NODE], ['pyright']);
  const { lsp } = await host(t, { hive: machine });
  const socket = await attached(lsp, 'hive');
  assert.deepEqual(started, [{
    command: 'node', args: [`${HIVE}/editor/servers/pyright/node_modules/.bin/pyright-langserver`, '--stdio'], cwd: ROOT,
    env: { GH_TOKEN: '', PATH: '/usr/bin:/home/u/.local/bin' },
  }]);
  assert.equal(socket.sent[0].root, ROOT);
  const init = await asked(socket, 1, 'initialize');
  assert.deepEqual([init.processId, init.rootUri], [null, `file://${ROOT}`]);
});

test('a workspace\'s own GH_TOKEN and PATH win in the distro, without the PATH\'s Windows folders (#1347)', async (t) => {
  const { machine, started } = distro('X', ['/opt/node/bin/node'], ['pyright']);
  const { lsp } = await host(t, { hive: machine }, { GH_TOKEN: 'own', PATH: '/opt/node/bin:/mnt/c/tools', LEVEL: '1' });
  await attached(lsp, 'hive');
  assert.deepEqual(started.map((s) => s.env), [{ GH_TOKEN: 'own', LEVEL: '1', PATH: '/opt/node/bin:/home/u/.local/bin' }]);
});

test('the socket closes as absent when the distro has no node of its own, and when only this computer has the server (#1347)', async (t) => {
  const windowsNode = distro('X', ['/mnt/c/nodejs/node'], ['pyright']);
  const nothing = distro('Y', [NODE], []);
  const { lsp, home } = await host(t, { hive: windowsNode.machine, web: nothing.machine });
  const dir = editorDir(home, { kind: 'server', id: 'pyright' });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'installed.json'), JSON.stringify({ version: '1.2.3', installedAt: '2026-12-26T00:00:00.000Z' }));
  assert.deepEqual((await attached(lsp, 'hive')).closed, { code: 4404, reason: 'requires node' });
  assert.deepEqual((await attached(lsp, 'web')).closed, { code: 4404, reason: 'not installed' });
  assert.deepEqual([windowsNode.started, nothing.started], [[], []]);
});

test('a checker\'s copy in the distro\'s project wins over the Hive\'s install there (#1347)', async (t) => {
  const own = `${ROOT}/node_modules/.bin/biome`;
  const { machine, started } = distro('X', [NODE, own], ['biome']);
  const { lsp } = await host(t, { hive: machine });
  await attached(lsp, 'hive', ['biome', 'biome']);
  assert.deepEqual(started.map(({ command, args }) => [command, ...args]), [[own, 'lsp-proxy']]);
});

test('two distros with the same folder have a process each, and stopping a server in one leaves the other\'s (#1347)', async (t) => {
  const [x, y] = [distro('X', [NODE], ['pyright']), distro('Y', [NODE], ['pyright'])];
  const { lsp } = await host(t, { hive: x.machine, web: y.machine });
  const [a, b] = [await attached(lsp, 'hive'), await attached(lsp, 'web')];
  assert.deepEqual([x.started.length, y.started.length], [1, 1]);
  await lsp.stopServer('pyright', 'wsl:X');
  assert.deepEqual([a.closed, b.closed], [{ code: 4404, reason: 'removed' }, undefined]);
  assert.deepEqual(await asked(b, 1, 'hive/count'), { inits: 0 });
});

test('a distro that is unavailable closes the socket as out of scope, with no console run and nothing logged (#1347)', async (t) => {
  const { lsp, store, logged } = await host(t, { hive: unavailableMachine('wsl:Gone', 'not_windows') });
  const socket = await attached(lsp, 'hive');
  assert.deepEqual([socket.closed, store.channels(), logged], [{ code: 4403, reason: 'no language server on this machine' }, [], []]);
});
