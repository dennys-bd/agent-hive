import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix, relative } from 'node:path';
import { parseConfig } from '../src/config.js';
import { editorDir } from '../src/editor-install.js';
import { type Launch, serverDef } from '../src/languages.js';
import { EDITOR_DEFAULTS, type EditorConfig, type ServerId, type State, type Worker } from '../src/types.js';
import { LSP_MUX_JS } from '../src/lsp-mux-manifest.js';
import { BRIDGE_JS, createWorkerLsp, hiveLaunch, renderDistroLsp, renderWorkerLsp, runLspServers, serverNames, settles, workerLaunches, workerLspPath } from '../src/worker-lsp.js';
import { assertMode } from './posix-only.js';
import { combConfig, fakeLog, LOCAL_STAGES, WORKSPACE } from './fakes.js';
import { installRecord, memoryDisk } from './memory-disk.js';
import { npmScriptPath, writeNpmEntry } from './npm-server.js';
import { tempDir } from './temp-dir.js';

// The language servers for the workers (#803): the launch the LSP host and the workers share, the .lsp.json, the writer and run.spawned's field.

const NODE_DIR = dirname(process.execPath); // a PATH that holds node, whatever machine runs the tests

// A server's install record: all hiveLaunch reads of an installed server, as the LSP host's own resolution does
async function installServer(home: string, id: ServerId, version = '1.0.0', withEntry = true): Promise<void> {
  const dir = editorDir(home, { kind: 'server', id });
  await mkdir(dir, { recursive: true });
  if (id === 'pyright' && withEntry) await writeNpmEntry(dir, 'pyright', 'pyright-langserver', ''); // win32 reads the package's own bin entry (#635)
  if (id === 'biome' && withEntry) await writeNpmEntry(dir, '@biomejs/biome', 'biome', '');
  await writeFile(join(dir, 'installed.json'), JSON.stringify({ version, installedAt: '2026-10-09T00:00:00.000Z' }));
}

test('hiveLaunch answers an installed server\'s launch, "not installed" without its record and "requires <tool>" when its runtime is not on PATH (#803)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'pyright');
  const pyright = serverDef('pyright');
  const script = npmScriptPath(editorDir(home, { kind: 'server', id: 'pyright' }), 'pyright', 'pyright-langserver');
  assert.deepEqual(await hiveLaunch(home, pyright, 'pyright-langserver', NODE_DIR, 'arm64'), { command: 'node', args: [script, '--stdio'] }, 'the host keeps its bare node');
  assert.deepEqual(await hiveLaunch(home, pyright, 'pyright-langserver', '', 'arm64'), { reason: 'requires node' });
  assert.deepEqual(await hiveLaunch(home, serverDef('gopls'), 'gopls', NODE_DIR, 'arm64'), { reason: 'not installed' });
});

const launch = (command: string): Launch => ({ command, args: ['--stdio'] });
const BRIDGE: Launch = { command: '/n/node', args: ['/d/lsp-bridge.js'] };
const editor = (languages: EditorConfig['languages'] = {}): { editor: EditorConfig } => ({ editor: { ...EDITOR_DEFAULTS, languages } });
// Every binary a test may launch, a checker's two among them: those must never reach a worker
const ALL: ReadonlyMap<string, Launch> = new Map([
  ['typescript-language-server/typescript-language-server', launch('/n/node')],
  ['clangd/clangd', launch('/h/clangd')],
  ['vscode-langservers-extracted/vscode-html-language-server', launch('/n/html')],
  ['vscode-langservers-extracted/vscode-css-language-server', launch('/n/css')],
  ['vscode-langservers-extracted/vscode-json-language-server', launch('/n/json')],
  ['biome/biome', launch('/n/biome')],
  ['eslint/vscode-eslint-language-server', launch('/n/eslint')],
]);

const OFF = { enabled: false, args: [] as string[], workspaces: 'all' as const };
const on = (args: string[] = [], workspaces: 'all' | string[] = 'all') => ({ enabled: true, args, workspaces });
// Every checker with a server off: the plain file of #803
const NO_CHECKERS: EditorConfig['languages'] = {
  typescript: { checkers: { biome: OFF, eslint: OFF, oxlint: OFF } }, web: { checkers: { biome: OFF } }, python: { checkers: { ruff: OFF } }, terraform: { checkers: { tflint: OFF } },
};
const only = (languages: EditorConfig['languages']): EditorConfig['languages'] =>
  Object.fromEntries(Object.entries(NO_CHECKERS).map(([id, c]) => [id, { checkers: { ...c?.checkers, ...languages[id as keyof typeof languages]?.checkers } }]));
const DIR = join('/h', 'lsp', WORKSPACE);
const TS_BRIDGE_ARGS = ['/d/lsp-bridge.js', 'typescript-language-server', 'typescript-language-server'];
const TS_EXTENSIONS = { '.ts': 'typescript', '.tsx': 'typescriptreact', '.js': 'javascript', '.jsx': 'javascriptreact', '.mjs': 'javascript', '.cjs': 'javascript' };

test('workerLaunches keys each language server binary that would launch, node as an absolute path; a server not installed and one missing its runtime are left out, a checker\'s server is in, keyed as a language\'s (#803, F5F62API-1)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'pyright');
  await installServer(home, 'gopls');
  await installServer(home, 'biome'); // a checker's server: joins a language's entry through the mux
  const launches = await workerLaunches(home, NODE_DIR, 'arm64');
  assert.deepEqual([...launches.keys()].sort(), ['biome/biome', 'gopls/gopls', 'pyright/pyright-langserver']);
  assert.equal(launches.get('pyright/pyright-langserver')?.command, join(NODE_DIR, basename(process.execPath)), 'the node the editor\'s host would run');
  assert.equal(launches.get('gopls/gopls')?.command, GOPLS(home));
  assert.deepEqual([...(await workerLaunches(home, '', 'arm64')).keys()], ['gopls/gopls'], 'no node on PATH: the npm server goes, the binary stays');
});

test('renderWorkerLsp: one entry per binary, named after it, each extension mapped to the languageId the editor sends; .tsx is typescriptreact; web splits over its three binaries; clangd\'s two languages merge; no checker (#803)', () => {
  const file = renderWorkerLsp(editor(NO_CHECKERS), WORKSPACE, ALL, BRIDGE, DIR)?.servers;
  assert.deepEqual(Object.keys(file ?? {}).sort(), ['clangd', 'typescript-language-server', 'vscode-css-language-server', 'vscode-html-language-server', 'vscode-json-language-server']);
  assert.deepEqual(file?.['typescript-language-server'], {
    command: '/n/node', args: ['/d/lsp-bridge.js', 'typescript-language-server', 'typescript-language-server'],
    extensionToLanguage: { '.ts': 'typescript', '.tsx': 'typescriptreact', '.js': 'javascript', '.jsx': 'javascriptreact', '.mjs': 'javascript', '.cjs': 'javascript' },
  });
  assert.deepEqual(file?.clangd.args, ['/d/lsp-bridge.js', 'clangd', 'clangd']);
  assert.deepEqual(file?.['vscode-css-language-server'].args, ['/d/lsp-bridge.js', 'vscode-langservers-extracted', 'vscode-css-language-server']);
  assert.deepEqual(file?.clangd.extensionToLanguage, { '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.hpp': 'cpp', '.m': 'objective-c', '.mm': 'objective-cpp' });
  assert.deepEqual(file?.['vscode-html-language-server'].extensionToLanguage, { '.html': 'html' });
  assert.deepEqual(file?.['vscode-css-language-server'].extensionToLanguage, { '.css': 'css', '.scss': 'scss', '.less': 'less' });
  assert.deepEqual(file?.['vscode-json-language-server'].extensionToLanguage, { '.json': 'json', '.jsonc': 'jsonc' });
});

test('renderWorkerLsp follows each language\'s server scope: a workspace outside it gets none of that language\'s extensions; nothing left, or nothing installed, is no file (#803)', () => {
  const objcOnSite = editor({ ...NO_CHECKERS, 'objective-c': { server: { workspaces: ['site'] } } });
  assert.deepEqual(Object.keys(renderWorkerLsp(objcOnSite, WORKSPACE, ALL, BRIDGE, DIR)?.servers.clangd.extensionToLanguage ?? {}), ['.c', '.h', '.cc', '.cpp', '.hpp']);
  assert.equal(renderWorkerLsp(objcOnSite, 'site', ALL, BRIDGE, DIR)?.servers.clangd.extensionToLanguage['.m'], 'objective-c');
  const none = { workspaces: [] as string[] };
  const off = editor({ typescript: { server: none }, cpp: { server: none }, 'objective-c': { server: none }, web: { server: none } });
  assert.equal(renderWorkerLsp(off, WORKSPACE, ALL, BRIDGE, DIR), undefined, 'every installed server out of scope');
  assert.equal(renderWorkerLsp(editor(), WORKSPACE, new Map(), BRIDGE, DIR), undefined, 'nothing installed');
});

test('settles: a server\'s installed, absent, failed or requires state rewrites the plugins; an installing tick and a syntax package do not (#803)', () => {
  const pyright = { kind: 'server', id: 'pyright', machine: 'local' } as const;
  const settled = [{ state: 'installed', version: '1' }, { state: 'absent' }, { state: 'failed', version: '1', step: 'npm', log: '' }, { state: 'requires', tool: 'node' }] as const;
  for (const state of settled) assert.equal(settles({ ...pyright, state }), true, state.state);
  assert.equal(settles({ ...pyright, state: { state: 'installing', percent: 40 } }), false);
  assert.equal(settles({ kind: 'syntax', id: 'vscode.go', machine: 'local', state: { state: 'installed', version: '1' } }), false);
  assert.equal(settles({ kind: 'server', id: 'pyright', machine: 'wsl:Debian', state: { state: 'installed', version: '1' } }), false, 'a distro\'s server changes nothing the host\'s runs launch (#1346)');
});

const TWO = [{ name: WORKSPACE, path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }, { name: 'site', path: '/site', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }];
const configOf = (languages: EditorConfig['languages'] = {}, workspaces = TWO) =>
  parseConfig(combConfig({ stages: LOCAL_STAGES, workspaces, editor: { ...EDITOR_DEFAULTS, languages } }));
const GOPLS = (home: string) => join(editorDir(home, { kind: 'server', id: 'gopls' }), 'bin', process.platform === 'win32' ? 'gopls.exe' : 'gopls');
const gone = (path: string): Promise<boolean> => access(path).then(() => false, () => true);

test('write gives each workspace its plugin (manifest and .lsp.json) and records its folder and entries; a workspace left with no server, and one removed from the config, lose their folder (#803)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'gopls');
  const lsp = createWorkerLsp({ home, log: fakeLog().log, env: { PATH: NODE_DIR }, arch: 'arm64' });
  await lsp.write(configOf());
  const dir = workerLspPath(home, WORKSPACE);
  assert.deepEqual([lsp.dir(WORKSPACE), lsp.servers(WORKSPACE)], [dir, ['gopls']]);
  assert.equal((JSON.parse(await readFile(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')) as { name: string }).name, 'hive-lsp');
  assert.deepEqual(JSON.parse(await readFile(join(dir, '.lsp.json'), 'utf8')), { gopls: { command: join(NODE_DIR, basename(process.execPath)), args: [BRIDGE_JS, 'gopls', 'gopls'], extensionToLanguage: { '.go': 'go' } } });
  await access(BRIDGE_JS); // the build emitted the script the entry names
  await lsp.write(configOf({ go: { server: { workspaces: ['site'] } } }));
  assert.deepEqual([lsp.dir(WORKSPACE), lsp.servers(WORKSPACE), await gone(dir)], [undefined, [], true], 'no server left in hive');
  assert.equal(lsp.dir('site'), workerLspPath(home, 'site'));
  await lsp.write(configOf({}, [TWO[0]]));
  assert.deepEqual([lsp.dir('site'), await gone(workerLspPath(home, 'site'))], [undefined, true], 'site left the config');
});

test('a workspace with an installed server but no node on its PATH gets no plugin: the bridge needs node (F5F62API-2)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'gopls');
  const lsp = createWorkerLsp({ home, log: fakeLog().log, env: { PATH: '' }, arch: 'arm64' });
  await lsp.write(configOf({}, [TWO[0]]));
  assert.deepEqual([lsp.dir(WORKSPACE), lsp.servers(WORKSPACE)], [undefined, []]);
});

test('a workspace\'s own PATH is the one its runtimes are found on, as the LSP host resolves them (#803)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'pyright');
  const lsp = createWorkerLsp({ home, log: fakeLog().log, env: { PATH: '' }, arch: 'arm64' });
  await lsp.write(configOf({}, [{ name: WORKSPACE, path: '/repo', env: { PATH: NODE_DIR }, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }, TWO[1]]));
  assert.deepEqual([lsp.servers(WORKSPACE), lsp.servers('site')], [['pyright-langserver', 'pyright-langserver+ruff'], []]);
});

test('a manifest is written readable by its user only: it holds the user\'s extra args (F5F62API-1)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'pyright');
  const lsp = createWorkerLsp({ home, log: fakeLog().log, env: { PATH: NODE_DIR }, arch: 'arm64' });
  await lsp.write(configOf({}, [TWO[0]]));
  await assertMode(t, join(workerLspPath(home, WORKSPACE), 'mux-pyright-langserver.json'), 0o600);
});

test('a manifest is 0600 even when a stale temp file with looser rights holds its name (F5F62API-1)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'pyright');
  const dir = workerLspPath(home, WORKSPACE);
  await mkdir(dir, { recursive: true });
  const stale = join(dir, 'mux-pyright-langserver.json.tmp');
  await writeFile(stale, 'old', { mode: 0o644 });
  await chmod(stale, 0o644);
  const lsp = createWorkerLsp({ home, log: fakeLog().log, env: { PATH: NODE_DIR }, arch: 'arm64' });
  await lsp.write(configOf({}, [TWO[0]]));
  await assertMode(t, join(dir, 'mux-pyright-langserver.json'), 0o600);
});

test('a write that fails is logged by the error\'s class and keeps the previous folder and record (#803)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'gopls');
  const { log, lines } = fakeLog();
  const lsp = createWorkerLsp({ home, log, env: { PATH: NODE_DIR }, arch: 'arm64' });
  const config = configOf({}, [TWO[0]]);
  await lsp.write(config);
  const dir = workerLspPath(home, WORKSPACE);
  const before = await readFile(join(dir, '.lsp.json'), 'utf8');
  await mkdir(join(dir, '.lsp.json.tmp')); // a folder holds the temp file's name: the write fails
  await installServer(home, 'rust-analyzer');
  await lsp.write(config);
  assert.equal(await readFile(join(dir, '.lsp.json'), 'utf8'), before);
  assert.deepEqual([lsp.dir(WORKSPACE), lsp.servers(WORKSPACE)], [dir, ['gopls']]);
  assert.ok(lines.some((line) => new RegExp(`^ERROR worker lsp ${WORKSPACE}: not written \\(\\w*Error\\)$`).test(line)), lines.join('\n')); // the class only, whichever the fs raises (SystemError for a folder)
  assert.equal(lines.join('\n').includes(home), false, 'no path in the log');
});

test('two writes in flight run one at a time: the second waits for the first, and the later config is what stays on disk (#803)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const gopls: ReadonlyMap<string, Launch> = new Map([['gopls/gopls', { command: '/g/gopls', args: [] }]]);
  const launches = async (): Promise<ReadonlyMap<string, Launch>> => {
    calls += 1;
    if (calls === 1) await held; // the first write is slow: without the chain the second would overtake it
    return gopls;
  };
  const lsp = createWorkerLsp({ home, log: fakeLog().log, env: { PATH: NODE_DIR }, launches });
  const config = configOf({}, [TWO[0]]);
  const first = lsp.write(config);
  const second = lsp.write(configOf({ go: { server: { workspaces: [] } } }, [TWO[0]]));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(calls, 1, 'the second write has not started');
  release();
  await Promise.all([first, second]);
  assert.deepEqual([calls, lsp.dir(WORKSPACE), await gone(workerLspPath(home, WORKSPACE))], [2, undefined, true]);
});

test('workerLspPath refuses a name that would leave the lsp folder (#803)', () => {
  for (const name of ['', '.', '..']) assert.throws(() => workerLspPath('/h', name), /outside the lsp folder/);
  assert.equal(workerLspPath('/h', 'a/b'), join('/h', 'lsp', 'a%2Fb'));
});

test('workerLaunches leaves out a server whose runtime PATH finds only through a relative folder: .lsp.json needs an absolute command (#803)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'pyright');
  const bin = await tempDir(t, 'wlsp-bin-');
  await writeFile(join(bin, 'node'), '#!/bin/sh\n');
  await chmod(join(bin, 'node'), 0o755);
  const launches = await workerLaunches(home, relative(process.cwd(), bin), 'arm64');
  assert.equal(launches.has('pyright/pyright-langserver'), false);
});

test('on win32 an npm server needs its package.json\'s bin entry for the binary: none, or one that leaves the package, reads not installed (#635)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  await installServer(home, 'pyright', '1.0.0', false); // the test writes the package.json itself
  const pyright = serverDef('pyright');
  const pkg = join(editorDir(home, { kind: 'server', id: 'pyright' }), 'node_modules', 'pyright');
  const onWin32 = (): ReturnType<typeof hiveLaunch> => hiveLaunch(home, pyright, 'pyright-langserver', '', 'x64', 'win32');
  assert.deepEqual(await onWin32(), { reason: 'not installed' }, 'no package.json');
  await mkdir(pkg, { recursive: true });
  for (const bin of [{ pyright: 'index.js' }, { 'pyright-langserver': '../../evil.js' }, { 'pyright-langserver': 'C:\\evil.js' }, 'index.js']) {
    await writeFile(join(pkg, 'package.json'), JSON.stringify({ bin }));
    assert.deepEqual(await onWin32(), { reason: 'not installed' }, JSON.stringify(bin));
  }
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ bin: { 'pyright-langserver': 'langserver.index.js' } }));
  assert.deepEqual(await onWin32(), { reason: 'requires node' }, 'the entry is read; the runtime check comes next');
});

test('no checker on: every entry as #803 writes it, no manifest (F5F62API-1)', () => {
  const files = renderWorkerLsp(editor(NO_CHECKERS), WORKSPACE, ALL, BRIDGE, DIR);
  assert.deepEqual(files?.manifests, {});
  assert.deepEqual(files?.servers['typescript-language-server'], { command: '/n/node', args: TS_BRIDGE_ARGS, extensionToLanguage: TS_EXTENSIONS });
});

test('eslint on for typescript: its entry runs the mux under ELECTRON_RUN_AS_NODE on its manifest, which holds the language server\'s bridge and eslint\'s Hive launch, no project copy (F5F62API-1)', () => {
  const files = renderWorkerLsp(editor(only({ typescript: { checkers: { eslint: on() } } })), WORKSPACE, ALL, BRIDGE, DIR);
  assert.deepEqual(files?.servers['typescript-language-server'], {
    command: process.execPath, args: [LSP_MUX_JS, join(DIR, 'mux-typescript-language-server.json')], env: { ELECTRON_RUN_AS_NODE: '1' }, extensionToLanguage: TS_EXTENSIONS,
  });
  assert.deepEqual(files?.manifests, { 'mux-typescript-language-server.json': {
    primary: { command: '/n/node', args: TS_BRIDGE_ARGS }, checkers: [{ id: 'eslint', hive: { command: '/n/eslint', args: ['--stdio'] } }],
  } });
  assert.deepEqual(files?.servers['vscode-css-language-server'].args, ['/d/lsp-bridge.js', 'vscode-langservers-extracted', 'vscode-css-language-server'], 'web has no checker on: plain');
});

test('biome joins the typescript entry and each of web\'s three, with its Hive launch and the project\'s copy; extra args go after the server\'s own (F5F62API-1)', () => {
  const files = renderWorkerLsp(editor(only({ typescript: { checkers: { biome: on(['--config-path', 'x']) } }, web: { checkers: { biome: on(['--config-path', 'x']) } } })), WORKSPACE, ALL, BRIDGE, DIR);
  assert.deepEqual(Object.keys(files?.manifests ?? {}).sort(), ['mux-typescript-language-server.json', 'mux-vscode-css-language-server.json',
    'mux-vscode-html-language-server.json', 'mux-vscode-json-language-server.json']);
  assert.deepEqual(files?.manifests['mux-vscode-css-language-server.json']?.checkers, [{ id: 'biome',
    hive: { command: '/n/biome', args: ['--stdio', '--config-path', 'x'] }, project: { candidates: ['node_modules/.bin/biome'], args: ['lsp-proxy', '--config-path', 'x'] } }]);
});

test('a checker off, out of the workspace\'s scope, or neither installed nor with a project copy is absent (F5F62API-1)', () => {
  const siteOnly = editor(only({ typescript: { checkers: { eslint: on([], ['site']) } } }));
  assert.deepEqual(renderWorkerLsp(siteOnly, WORKSPACE, ALL, BRIDGE, DIR)?.manifests, {});
  assert.ok(renderWorkerLsp(siteOnly, 'site', ALL, BRIDGE, DIR)?.manifests['mux-typescript-language-server.json']);
  const noEslint = new Map([...ALL].filter(([key]) => !key.startsWith('eslint/')));
  assert.deepEqual(renderWorkerLsp(editor(only({ typescript: { checkers: { eslint: on() } } })), WORKSPACE, noEslint, BRIDGE, DIR)?.manifests, {});
});

test('serverNames lists each entry, then each checker it carries as <binary>+<checker> (F5F62API-1)', () => {
  const files = renderWorkerLsp(editor(only({ typescript: { checkers: { eslint: on(), oxlint: on() } } })), WORKSPACE, ALL, BRIDGE, DIR);
  assert.deepEqual(files === undefined ? [] : serverNames(files).filter((n) => n.startsWith('typescript')),
    ['typescript-language-server', 'typescript-language-server+eslint', 'typescript-language-server+oxlint']);
});

test('write puts each mux manifest in the workspace\'s plugin folder, where its .lsp.json entry points (F5F62API-1)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  const lsp = createWorkerLsp({ home, log: fakeLog().log, launches: async () => ALL });
  await lsp.write(configOf(only({ typescript: { checkers: { eslint: on() } } }), [TWO[0]]));
  const dir = workerLspPath(home, WORKSPACE);
  const entry = (JSON.parse(await readFile(join(dir, '.lsp.json'), 'utf8')) as Record<string, { args: string[] }>)['typescript-language-server'];
  assert.equal(entry.args[1], join(dir, 'mux-typescript-language-server.json'));
  assert.equal((JSON.parse(await readFile(entry.args[1], 'utf8')) as { checkers: { id: string }[] }).checkers[0].id, 'eslint');
});

test('servers() lists each attached checker as <binary>+<checker>; a manifest whose entry lost its checkers is removed (F5F62API-1)', async (t) => {
  const home = await tempDir(t, 'wlsp-home-');
  const lsp = createWorkerLsp({ home, log: fakeLog().log, launches: async () => ALL });
  await lsp.write(configOf(only({ typescript: { checkers: { eslint: on() } } }), [TWO[0]]));
  const manifest = join(workerLspPath(home, WORKSPACE), 'mux-typescript-language-server.json');
  assert.deepEqual(lsp.servers(WORKSPACE).filter((n) => n.startsWith('typescript')), ['typescript-language-server', 'typescript-language-server+eslint']);
  await lsp.write(configOf(NO_CHECKERS, [TWO[0]]));
  assert.deepEqual([lsp.servers(WORKSPACE).filter((n) => n.startsWith('typescript')), await gone(manifest)], [['typescript-language-server'], true]);
});

const DISTRO_ROOT = '/home/u/.config/agent-hive/wsl';

test('workerLaunches on another disk reads its records and PATH there, with its paths and its platform\'s launches (#1348)', async () => {
  const { fs } = memoryDisk(Object.fromEntries([installRecord(DISTRO_ROOT, 'pyright'), installRecord(DISTRO_ROOT, 'gopls'), ['/usr/bin/node', '']]));
  const disk = { fs, paths: posix };
  const launches = await workerLaunches(DISTRO_ROOT, '/opt/none:/usr/bin', 'x64', 'linux', disk);
  assert.deepEqual([...launches].sort(([a], [b]) => (a < b ? -1 : 1)), [
    ['gopls/gopls', { command: `${DISTRO_ROOT}/editor/servers/gopls/bin/gopls`, args: [] }],
    ['pyright/pyright-langserver', { command: '/usr/bin/node', args: [`${DISTRO_ROOT}/editor/servers/pyright/node_modules/.bin/pyright-langserver`, '--stdio'] }],
  ]);
  assert.deepEqual([...(await workerLaunches(DISTRO_ROOT, '/opt/none', 'x64', 'linux', disk)).keys()], ['gopls/gopls'], 'no node there: the host\'s is never taken');
});

const RUN_LSP = `${DISTRO_ROOT}/runs/P1/lsp`;
const DISTRO_MUX: Launch = { command: '/usr/bin/node', args: [`${DISTRO_ROOT}/lsp-mux.mjs`] };
const NO_HIVE = { CLAUDE_CODE_OAUTH_TOKEN: '', GH_TOKEN: '', GITLAB_TOKEN: '', HIVE_PORT: '', HIVE_PTY_ID: '', HIVE_SECRET_FILE: '' };

test('renderDistroLsp: a plain entry is the installed server\'s own launch, with the Hive\'s variables empty (#1348)', () => {
  const files = renderDistroLsp(editor(NO_CHECKERS), WORKSPACE, ALL, DISTRO_MUX, RUN_LSP, posix);
  assert.deepEqual(files?.manifests, {});
  assert.deepEqual(files?.servers['typescript-language-server'], { command: '/n/node', args: ['--stdio'], env: NO_HIVE, extensionToLanguage: TS_EXTENSIONS });
  assert.deepEqual(files?.servers.clangd.command, '/h/clangd');
});

test('renderDistroLsp: an entry with a checker runs the distro\'s mux on its manifest, whose primary is the server; without a mux it is plain (#1348)', () => {
  const config = editor(only({ typescript: { checkers: { eslint: on(['--x']) } } }));
  const files = renderDistroLsp(config, WORKSPACE, ALL, DISTRO_MUX, RUN_LSP, posix);
  assert.deepEqual(files?.servers['typescript-language-server'], {
    command: '/usr/bin/node', args: [`${DISTRO_ROOT}/lsp-mux.mjs`, `${RUN_LSP}/mux-typescript-language-server.json`], env: NO_HIVE, extensionToLanguage: TS_EXTENSIONS,
  });
  assert.deepEqual(files?.manifests, { 'mux-typescript-language-server.json': {
    primary: { command: '/n/node', args: ['--stdio'] }, checkers: [{ id: 'eslint', hive: { command: '/n/eslint', args: ['--stdio', '--x'] } }],
  } });
  const plain = renderDistroLsp(config, WORKSPACE, ALL, undefined, RUN_LSP, posix);
  assert.deepEqual([plain?.manifests, plain?.servers['typescript-language-server'].command], [{}, '/n/node']);
});

test('renderDistroLsp answers nothing when no server is left for the workspace (#1348)', () => {
  assert.equal(renderDistroLsp(editor(), WORKSPACE, new Map(), DISTRO_MUX, RUN_LSP, posix), undefined);
});

test('run.spawned names no language server for a run on a distro, whose servers are not the host\'s, and the workspace\'s for a local one (#1348)', () => {
  const fieldsOf = (machine: Record<string, string>): unknown => {
    const state = { tasks: [], activityRecords: [], activities: [{ id: 'A1', workspace: WORKSPACE, ...machine }] } as unknown as State;
    return runLspServers({ servers: () => ['gopls'] }, () => undefined)(state, { activityId: 'A1' } as unknown as Worker);
  };
  assert.deepEqual(fieldsOf({ machine: 'wsl:Debian' }), {});
  assert.deepEqual(fieldsOf({}), { lsp_servers: ['gopls'] });
});
