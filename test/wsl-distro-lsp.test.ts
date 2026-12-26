// The language servers of a run in a distro (#1348): which plugin files it gets, over a distro whose disk is in memory with POSIX paths, so
// every lane runs it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverDef } from '../src/languages.js';
import { type Machine, MachineError, type MachineFs } from '../src/machine.js';
import { EDITOR_DEFAULTS, type EditorConfig } from '../src/types.js';
import { distroLsp, type DistroLsp, type DistroLspDeps, type DistroLspRun, muxCopy } from '../src/wsl/distro-lsp.js';
import { fakeMachine } from './fake-machine.js';
import { installRecord, memoryDisk } from './memory-disk.js';

const HOME = '/home/u';
const ROOT = `${HOME}/.config/agent-hive/wsl`;
const DIR = `${ROOT}/runs/P1/lsp`;
const MUX = `${ROOT}/lsp-mux.mjs`;
const NODE: [string, string] = ['/usr/bin/node', ''];
const TS_SCRIPT = `${ROOT}/editor/servers/typescript-language-server/node_modules/.bin/typescript-language-server`;
const RUN: DistroLspRun = { agent: 'claude', workspace: 'acme', path: '/usr/bin:/bin', dir: DIR };
const NO_HIVE = { CLAUDE_CODE_OAUTH_TOKEN: '', GH_TOKEN: '', GITLAB_TOKEN: '', HIVE_PORT: '', HIVE_PTY_ID: '', HIVE_SECRET_FILE: '' };
const OFF = { enabled: false, args: [] as string[], workspaces: 'all' as const };
const NO_CHECKERS: EditorConfig['languages'] = { typescript: { checkers: { biome: OFF, eslint: OFF, oxlint: OFF } } };

interface Entry { command: string; args: string[]; env: Record<string, string> }
interface Launched { command: string; args: string[] }
interface Manifest { primary: Launched; checkers: { id: string; hive?: Launched; project?: { candidates: string[] } }[] }

function rig(files: [string, string][], languages: EditorConfig['languages'] = {}, over: Partial<DistroLspDeps> = {}) {
  const { fs } = memoryDisk(Object.fromEntries(files));
  const machine = fakeMachine({ env: {}, fs, info: { platform: 'linux', arch: 'x64', homedir: HOME, path: '/usr/bin' } });
  const lines: string[] = [];
  const copies: string[] = [];
  const deps: DistroLspDeps = {
    machine, editor: () => ({ ...EDITOR_DEFAULTS, languages }), log: (line) => { lines.push(line); },
    muxFile: async () => {
      copies.push(MUX);
      return MUX;
    },
    ...over,
  };
  return { deps, lines, copies };
}

const textOf = (lsp: DistroLsp | undefined, name: string): string => lsp?.files.find((file) => file.path === `${DIR}/${name}`)?.text ?? assert.fail(`no ${name}`);
const entriesOf = (lsp: DistroLsp | undefined): Record<string, Entry> => JSON.parse(textOf(lsp, '.lsp.json')) as Record<string, Entry>;
const manifestOf = (lsp: DistroLsp | undefined, binary: string): Manifest => JSON.parse(textOf(lsp, `mux-${binary}.json`)) as Manifest;

test('a TypeScript server installed: its entry runs the mux copy on its manifest, whose primary is the server, and every path is the distro\'s (#1348)', async () => {
  const { deps, lines, copies } = rig([NODE, installRecord(ROOT, 'typescript-language-server')]);
  const lsp = await distroLsp(deps, RUN);
  assert.equal(lsp?.dir, DIR);
  assert.deepEqual(lsp?.files.map((file) => file.path).sort(), [`${DIR}/.claude-plugin/plugin.json`, `${DIR}/.lsp.json`, `${DIR}/mux-typescript-language-server.json`]);
  const entry = entriesOf(lsp)['typescript-language-server']!;
  assert.deepEqual([entry.command, entry.args, entry.env], ['/usr/bin/node', [MUX, `${DIR}/mux-typescript-language-server.json`], NO_HIVE]);
  const manifest = manifestOf(lsp, 'typescript-language-server');
  assert.deepEqual(manifest.primary, { command: '/usr/bin/node', args: [TS_SCRIPT, '--stdio'] });
  assert.deepEqual(manifest.checkers.map((c) => [c.id, c.hive]), [['biome', undefined], ['oxlint', undefined]], 'only the project\'s copies, whose candidates are relative to the worktree');
  assert.deepEqual([lines, copies], [[], [MUX]]);
});

test('no checker on: the entry is the distro\'s node on the installed script, and no mux is copied (#1348)', async () => {
  const { deps, copies } = rig([NODE, installRecord(ROOT, 'typescript-language-server')], NO_CHECKERS);
  const entry = entriesOf(await distroLsp(deps, RUN))['typescript-language-server']!;
  assert.deepEqual([entry.command, entry.args, entry.env], ['/usr/bin/node', [TS_SCRIPT, '--stdio'], NO_HIVE]);
  assert.deepEqual(copies, []);
});

test('a checker installed in the distro is in the manifest by its distro path, with the user\'s extra args (#1348)', async () => {
  const biome = { enabled: true, args: ['--config-path', 'x'], workspaces: 'all' as const };
  const { deps } = rig([NODE, installRecord(ROOT, 'typescript-language-server'), installRecord(ROOT, 'biome')], { typescript: { checkers: { biome, eslint: OFF, oxlint: OFF } } });
  const [checker] = manifestOf(await distroLsp(deps, RUN), 'typescript-language-server').checkers;
  assert.deepEqual(checker?.hive, { command: '/usr/bin/node', args: [`${ROOT}/editor/servers/biome/node_modules/.bin/biome`, ...serverDef('biome').args, '--config-path', 'x'] });
});

test('a language whose server leaves the workspace out has no entry; with no other server there is no plugin (#1348)', async () => {
  const scoped: EditorConfig['languages'] = { go: { server: { workspaces: ['site'] } } };
  const two = rig([NODE, installRecord(ROOT, 'gopls'), installRecord(ROOT, 'typescript-language-server')], { ...NO_CHECKERS, ...scoped });
  assert.deepEqual(Object.keys(entriesOf(await distroLsp(two.deps, RUN))), ['typescript-language-server']);
  assert.equal(await distroLsp(rig([installRecord(ROOT, 'gopls')], scoped).deps, RUN), undefined);
});

test('a node only under a Windows drive is not the distro\'s: the npm server is left out and gopls stays, plain (#1348)', async () => {
  const { deps, lines, copies } = rig([['/mnt/c/nodejs/node', ''], installRecord(ROOT, 'typescript-language-server'), installRecord(ROOT, 'gopls')]);
  const entries = entriesOf(await distroLsp(deps, { ...RUN, path: '/mnt/c/nodejs:/usr/bin' }));
  assert.deepEqual(Object.keys(entries), ['gopls']);
  assert.equal(entries.gopls?.command, `${ROOT}/editor/servers/gopls/bin/gopls`);
  assert.deepEqual([lines, copies], [[], []]);
});

test('node is the first one on the run\'s own PATH, for the server and the mux alike (#1348)', async () => {
  const { deps } = rig([NODE, ['/ws/bin/node', ''], installRecord(ROOT, 'typescript-language-server')]);
  const lsp = await distroLsp(deps, { ...RUN, path: '/ws/bin:/usr/bin' });
  assert.equal(entriesOf(lsp)['typescript-language-server']?.command, '/ws/bin/node');
  assert.equal(manifestOf(lsp, 'typescript-language-server').primary.command, '/ws/bin/node');
});

test('nothing installed, or no config yet: no plugin, no log line and no mux copy (#1348)', async () => {
  for (const { deps, lines, copies } of [rig([NODE]), rig([NODE, installRecord(ROOT, 'gopls')], {}, { editor: () => undefined })]) {
    assert.equal(await distroLsp(deps, RUN), undefined);
    assert.deepEqual([lines, copies], [[], []]);
  }
});

const broken = (machine: Machine): Machine => ({ ...machine, info: () => { throw new MachineError(`gone: ${HOME}`, { code: MachineError.UNAVAILABLE }); } });

test('a lookup that throws gives no plugin and one log line, with the error\'s class and code and no path (#1348)', async () => {
  const { deps, lines } = rig([]);
  assert.equal(await distroLsp({ ...deps, machine: broken(deps.machine) }, RUN), undefined);
  assert.deepEqual(lines, ['wsl worker lsp acme: no language servers (MachineError machine_unavailable)']);
});

test('Codex and Copilot, which load no such plugin, ask the machine nothing (#1348)', async () => {
  for (const agent of ['codex', 'copilot'] as const) {
    const { deps, lines } = rig([]);
    assert.equal(await distroLsp({ ...deps, machine: broken(deps.machine) }, { ...RUN, agent }), undefined);
    assert.deepEqual(lines, [], agent);
  }
});

test('a mux that cannot be copied leaves the server\'s entry plain, with one log line (#1348)', async () => {
  const { deps, lines } = rig([NODE, installRecord(ROOT, 'typescript-language-server')], {}, {
    muxFile: async () => { throw new MachineError(`EROFS: ${MUX}`, { code: 'EROFS' }); },
  });
  const lsp = await distroLsp(deps, RUN);
  assert.deepEqual(entriesOf(lsp)['typescript-language-server']?.args, [TS_SCRIPT, '--stdio']);
  assert.equal(lsp?.files.some((file) => file.path.includes('/mux-')), false);
  assert.deepEqual(lines, ['wsl worker lsp acme: the checkers are left out (MachineError EROFS)']);
});

test('muxCopy writes the host\'s bundle into the distro\'s Hive folder once for the runs that ask together, and tries again after a failure (#1348)', async () => {
  const { files, fs } = memoryDisk();
  const distro = fakeMachine({ env: {}, fs, info: { platform: 'linux', homedir: HOME } });
  let reads = 0;
  const readFile = (async () => {
    reads += 1;
    if (reads === 1) throw new MachineError('EBUSY', { code: 'EBUSY' });
    return Buffer.from('the mux');
  }) as unknown as MachineFs['readFile'];
  const copy = muxCopy(distro, fakeMachine({ fs: { readFile } }), 'bundle.mjs');
  await assert.rejects(copy(), { code: 'EBUSY' });
  assert.deepEqual(await Promise.all([copy(), copy()]), [MUX, MUX]);
  assert.equal(await copy(), MUX);
  assert.deepEqual([reads, [...files]], [2, [[MUX, 'the mux']]]);
});

test('the mux runs on the Hive\'s Node when the helper does, and on the PATH\'s otherwise; the server stays on the distro\'s own (#1314)', async () => {
  const files = [NODE, installRecord(ROOT, 'typescript-language-server')] as [string, string][];
  for (const [hiveNode, command] of [[`${ROOT}/node`, `${ROOT}/node`], [undefined, '/usr/bin/node']] as const) {
    const lsp = await distroLsp(rig(files, {}, { hiveNode: () => hiveNode }).deps, RUN);
    assert.equal(entriesOf(lsp)['typescript-language-server']?.command, command);
    assert.equal(manifestOf(lsp, 'typescript-language-server').primary.command, '/usr/bin/node');
  }
});
