// The language servers for the workers (#803): the servers the Hive installs for the editor pane (#780), handed to every agent run through a
// plugin per workspace, <home>/lsp/<workspace>/, in which each runner writes its own files (#924: Claude's LSP tool reads its .lsp.json at
// launch). Each entry runs the bridge to the LSP host (F5F62API-2), so a worker and the editor pane share one process per binary.
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { activityOfWorker, taskOfWorker } from './activities.js';
import { checkerArgs, CHECKERS, checkerOn, type LspCheckerDef } from './checkers.js';
import { taskWorkspace } from './config.js';
import { editorDir, HOST_DISK, readInstalled } from './editor-install.js';
import { findOnPath } from './formatter-detect.js';
import { HOST } from './host-fs.js';
import { type Arch, inScope, LANGUAGES, type Launch, lspLanguageId, runtimeTools, type ServerDef, serverDef, serverFor } from './languages.js';
import type { Logger } from './log.js';
import { LSP_MUX_JS, type MuxChecker, type MuxManifest, muxManifestName } from './lsp-mux-manifest.js';
import type { Machine, MachineFs } from './machine.js';
import { replaceFile } from './replace-file.js';
import { AGENT_IDS, type Config, type EditorConfig, type EditorInstallEvent, type LanguageId, LOCAL_MACHINE, type State, type Worker, type Workspace, WSL_MACHINE_PREFIX } from './types.js';
import { runners } from './agents/registry.js';
import type { LspServerEntry } from './agents/runner.js';

/** The built bridge beside this module (F5F62API-2), as bin/hive.js finds dist/. */
export const BRIDGE_JS = fileURLToPath(new URL('./lsp-bridge.js', import.meta.url));

/** This Mac's arch as the installs name it (#780). */
export const hostArch = (): Arch => (process.arch === 'arm64' ? 'arm64' : 'x64');

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
// A bin path that stays in its package: relative, with / only, never up
const isInPackage = (entry: unknown): entry is string =>
  typeof entry === 'string' && entry !== '' && !entry.startsWith('/') && !/[\\:]/.test(entry) && !entry.split('/').includes('..');

/** Whose disk and paths a launch is resolved on (#1348): the host's unless a caller names a distro's. */
export interface LspDisk { fs: Pick<MachineFs, 'access' | 'stat' | 'readFile'>; paths: Machine['paths'] }
const hostDisk = (): LspDisk => ({ fs: HOST_DISK, paths: HOST.paths });
const PACKAGE_MAX = 1 << 20; // a package.json is a few KiB

// An npm server's own script for `binary` (#635): its package.json's bin, read on every launch so a package that moves it is followed; npm's
// string form is the package's own binary. Undefined for no package.json, no entry, or one that leaves the package
async function npmEntry({ fs, paths }: LspDisk, dir: string, source: string, binary: string): Promise<string | undefined> {
  try {
    const manifest: unknown = JSON.parse(await fs.readFile(paths.join(dir, 'node_modules', source, 'package.json'), { maxBytes: PACKAGE_MAX, encoding: 'utf8' }));
    const bin = isRecord(manifest) ? manifest.bin : undefined;
    const entry = typeof bin === 'string' ? (binary === source.split('/').at(-1) ? bin : undefined) : isRecord(bin) ? bin[binary] : undefined;
    return isInPackage(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}

/** How the Hive's own install of `server` launches `binary` (#780, #803), shared by the LSP host and the workers' plugins: an installed server's
 * record and folder, or a system server's tool; every runtime tool must be on `path`. Otherwise the reason, which the host's close carries:
 * `not installed` (an npm server on win32 also without its package.json's bin entry, #635) or `requires <tool>`. */
export async function hiveLaunch(home: string, server: ServerDef, binary: string, path: string, arch: Arch, platform: NodeJS.Platform = process.platform, disk: LspDisk = hostDisk()): Promise<Launch | { reason: string }> {
  const target = { kind: 'server', id: server.id } as const;
  const dir = editorDir(home, target, disk.paths);
  const installed = server.install === 'system' ? undefined : await readInstalled(home, target, disk.fs, disk.paths);
  if (server.install !== 'system' && installed === undefined) return { reason: 'not installed' };
  // win32 runs node on the package's own entry, not on .bin's shims (#635): a package without one is not installed
  const isNpmOnWin32 = server.install === 'npm' && platform === 'win32';
  const entry = isNpmOnWin32 ? await npmEntry(disk, dir, server.source, binary) : undefined;
  if (isNpmOnWin32 && entry === undefined) return { reason: 'not installed' };
  for (const tool of runtimeTools(server)) if ((await findOnPath(disk.fs, tool, path, { platform })) === undefined) return { reason: `requires ${tool}` };
  return server.launch({ dir, arch, platform, version: installed?.version ?? '', entry }, binary);
}

/** A workspace's servers (#803): one entry per server binary, named after it; each runner writes them as its plugin's files (#924). */
export type LspFile = Record<string, LspServerEntry>;

// Each catalog language's own server. Claude Code takes the first server that claims an extension, so a checker's server (#782) cannot be an
// entry of its own: it would shadow the language's server or be shadowed by it. It joins the entry through the LSP mux (F5F62API-1) instead
const LANGUAGE_SERVERS = [...new Set(LANGUAGES.flatMap((l) => (l.server === undefined ? [] : [l.server])))];
// The checkers that join an entry: dart's server is the dart language's own, already an entry
const MUX_CHECKERS = CHECKERS.filter((def): def is LspCheckerDef => def.kind === 'lsp' && !LANGUAGE_SERVERS.includes(def.server));
// Electron's execPath runs a script as plain Node only with it (src/daemon.ts)
const MUX_RUNTIME = { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } } as const;

// .lsp.json refuses a bare command with spaces: a runtime tool (node, a system server's own) becomes the absolute path PATH gives it, which is
// also the runtime the editor's host runs
async function absolute(launch: Launch, path: string, platform: NodeJS.Platform = process.platform, { fs, paths }: LspDisk = hostDisk()): Promise<Launch | undefined> {
  if (paths.isAbsolute(launch.command)) return launch;
  const found = await findOnPath(fs, launch.command, path, { platform });
  return found !== undefined && paths.isAbsolute(found) ? { ...launch, command: found } : undefined;
}

/** Every language server and checker server binary a worker on `path` could launch (#803), keyed `<server>/<binary>`, its command absolute. */
export async function workerLaunches(home: string, path: string, arch: Arch, platform: NodeJS.Platform = process.platform, disk: LspDisk = hostDisk()): Promise<ReadonlyMap<string, Launch>> {
  const ids = [...LANGUAGE_SERVERS, ...MUX_CHECKERS.map((def) => def.server)];
  const binaries = ids.flatMap((id) => serverDef(id).binaries.map((binary) => ({ server: serverDef(id), binary })));
  const found = await Promise.all(binaries.map(async ({ server, binary }) => {
    const launch = await hiveLaunch(home, server, binary, path, arch, platform, disk);
    return [`${server.id}/${binary}`, 'reason' in launch ? undefined : await absolute(launch, path, platform, disk)] as const;
  }));
  return new Map(found.flatMap(([key, launch]) => (launch === undefined ? [] : [[key, launch] as const])));
}

/** A workspace's plugin files (#803, F5F62API-1): its servers, and the manifest of each entry that runs the mux, keyed by file name. */
export interface WorkerLspFiles { servers: LspFile; manifests: Record<string, MuxManifest> }

type EntryStart = Omit<LspServerEntry, 'extensionToLanguage'>;
// How an entry starts, all that differs between this computer's plugin and a distro's (#1348). mux absent: no entry runs one
interface EntryStarts { plain(launch: Launch, server: string, binary: string): EntryStart; mux?(manifest: string): EntryStart }
interface PlainEntry { entry: LspServerEntry; languages: ReadonlySet<LanguageId> }

// For each catalog language whose server's scope covers `workspace` and whose binary is in `launches`, its extensions go under that binary's
// entry, each mapped to the languageId the editor sends in didOpen. web splits its extensions over its three binaries (serverFor), and clangd's
// two languages merge into one entry
function plainEntries(config: Pick<Config, 'editor'>, workspace: string, launches: ReadonlyMap<string, Launch>, start: EntryStarts['plain']): ReadonlyMap<string, PlainEntry> {
  const served = LANGUAGES.filter((l) => l.server !== undefined && inScope(config.editor.languages[l.id]?.server?.workspaces ?? 'all', workspace));
  const pairs = served.flatMap((l) => l.extensions.flatMap((ext) => {
    const found = serverFor(l.id, ext);
    const launch = found === undefined ? undefined : launches.get(`${found.server.id}/${found.binary}`);
    return found === undefined || launch === undefined ? [] : [{ launch, server: found.server.id, binary: found.binary, ext, language: l.id }];
  }));
  // a local accumulator: spreading one in a reduce is quadratic
  const entries = new Map<string, { entry: LspServerEntry; languages: Set<LanguageId> }>();
  for (const { launch, server, binary, ext, language } of pairs) {
    const found = entries.get(binary) ?? { entry: { ...start(launch, server, binary), extensionToLanguage: {} }, languages: new Set<LanguageId>() };
    found.entry.extensionToLanguage[ext] = lspLanguageId(`x${ext}`);
    found.languages.add(language);
    entries.set(binary, found);
  }
  return entries;
}

// One checker as the mux launches it: the Hive's install, and the worktree's own copy when the checker runs from one. Neither: it is left out
function muxChecker(editor: EditorConfig, def: LspCheckerDef, launches: ReadonlyMap<string, Launch>): MuxChecker | undefined {
  const extra = checkerArgs(editor, def);
  const server = serverDef(def.server);
  const found = launches.get(`${def.server}/${server.binaries[0]}`);
  const hive = found === undefined ? undefined : { command: found.command, args: [...found.args, ...extra] };
  const project = def.launchesProject && def.project.length > 0 ? { candidates: [...def.project], args: [...server.args, ...extra] } : undefined;
  return hive === undefined && project === undefined ? undefined : { id: def.id, ...(hive === undefined ? {} : { hive }), ...(project === undefined ? {} : { project }) };
}

const entryCheckers = (editor: EditorConfig, workspace: string, languages: ReadonlySet<LanguageId>, launches: ReadonlyMap<string, Launch>): MuxChecker[] =>
  MUX_CHECKERS.filter((def) => def.languages.some((l) => languages.has(l) && checkerOn(editor, l, def.id, workspace))).flatMap((def) => muxChecker(editor, def, launches) ?? []);

// One entry per server binary, named after it. One with a checker applicable runs the LSP mux on its manifest, whose primary is the plain entry
function renderEntries(config: Pick<Config, 'editor'>, workspace: string, launches: ReadonlyMap<string, Launch>, starts: EntryStarts): WorkerLspFiles | undefined {
  const plain = plainEntries(config, workspace, launches, starts.plain);
  if (plain.size === 0) return undefined;
  const rendered = [...plain].map(([binary, { entry, languages }]) => {
    const checkers = entryCheckers(config.editor, workspace, languages, launches);
    if (starts.mux === undefined || checkers.length === 0) return { binary, entry };
    const name = muxManifestName(binary);
    const mux: LspServerEntry = { ...starts.mux(name), extensionToLanguage: entry.extensionToLanguage };
    return { binary, entry: mux, manifest: { name, content: { primary: { command: entry.command, args: entry.args }, checkers } } };
  });
  return {
    servers: Object.fromEntries(rendered.map((r) => [r.binary, r.entry])),
    manifests: Object.fromEntries(rendered.flatMap((r) => (r.manifest === undefined ? [] : [[r.manifest.name, r.manifest.content]]))),
  };
}

/** A workspace's plugin files on this computer (#803, F5F62API-1), pure: every entry runs `bridge` with its server and binary, and the host runs
 * the server (F5F62API-2); a mux's manifest is written beside .lsp.json in `dir`. Undefined when no server is left. */
export const renderWorkerLsp = (config: Pick<Config, 'editor'>, workspace: string, launches: ReadonlyMap<string, Launch>, bridge: Launch, dir: string): WorkerLspFiles | undefined =>
  renderEntries(config, workspace, launches, {
    // launches only says which binaries are installed: the command is the bridge's
    plain: (_launch, server, binary) => ({ command: bridge.command, args: [...bridge.args, server, binary] }),
    mux: (manifest) => ({ command: MUX_RUNTIME.command, args: [LSP_MUX_JS, join(dir, manifest)], env: { ...MUX_RUNTIME.env } }),
  });

// The run's own, which a server would inherit from the agent: it is other people's code and needs none (#1348). The bridge's servers never see them
const NO_HIVE_ENV = { CLAUDE_CODE_OAUTH_TOKEN: '', GH_TOKEN: '', GITLAB_TOKEN: '', HIVE_PORT: '', HIVE_PTY_ID: '', HIVE_SECRET_FILE: '' } as const;

/** A distro run's plugin files (#1348), pure: every entry starts the server installed there, since a run there has no bridge to the Hive's LSP host.
 * mux: node on the bundled mux, in the distro; absent, every entry is plain. dir and paths: the distro's. Undefined when no server is left. */
export const renderDistroLsp = (config: Pick<Config, 'editor'>, workspace: string, launches: ReadonlyMap<string, Launch>, mux: Launch | undefined, dir: string, paths: Machine['paths']): WorkerLspFiles | undefined =>
  renderEntries(config, workspace, launches, {
    plain: ({ command, args }) => ({ command, args: [...args], env: { ...NO_HIVE_ENV } }),
    ...(mux === undefined ? {} : { mux: (manifest: string) => ({ command: mux.command, args: [...mux.args, paths.join(dir, manifest)], env: { ...NO_HIVE_ENV } }) }),
  });

/** run.spawned's names (#803, F5F62API-1): each entry, then each checker its mux runs as <binary>+<checker>. */
export const serverNames = ({ servers, manifests }: WorkerLspFiles): string[] =>
  Object.keys(servers).flatMap((binary) => [binary, ...(manifests[muxManifestName(binary)]?.checkers ?? []).map((c) => `${binary}+${c.id}`)]);

/** Whether an install event changes what the workers' plugins can launch (#803): a server's settled state, never an installing tick nor a
 * syntax package. */
export const settles = (event: EditorInstallEvent): boolean => event.kind === 'server' && event.machine === LOCAL_MACHINE && event.state.state !== 'installing';

export const LSP_DIR = 'lsp'; // <home>/lsp/<workspace>: the workers' language-server plugins (#803)
const DIR_MODE = 0o700; // under the home, this user's only
const FILE_MODE = 0o600; // a mux manifest holds the user's extra checker args

/** A workspace's plugin folder (#803), its name encoded as its protocol folder's is. No I/O. Throws for a name that would leave <home>/lsp:
 * the config's name rule already refuses those, but this path is also what a write removes. */
export function workerLspPath(home: string, workspace: string): string {
  const name = encodeURIComponent(workspace);
  if (name === '' || name === '.' || name === '..') throw new Error('workspace name outside the lsp folder');
  return join(home, LSP_DIR, name);
}

export interface WorkerLspDeps {
  home: string;
  log: Pick<Logger, 'error'>;
  env?: NodeJS.ProcessEnv; // the daemon's: its PATH unless a workspace sets its own; a test passes its own
  arch?: Arch;
  launches?: (path: string) => Promise<ReadonlyMap<string, Launch>>; // workerLaunches on the home; a test holds one back
}
export interface WorkerLsp {
  write(config: Pick<Config, 'comb' | 'editor'>): Promise<void>; // every workspace's plugin; queued, never rejects
  dir(workspace: string): string | undefined; // the folder the last write left, for the spawn: no I/O
  servers(workspace: string): string[]; // its .lsp.json's entry names and each attached checker as <binary>+<checker>, for run.spawned: no I/O
}

const MUX_FILE = /^mux-.+\.json$/;
// An entry that lost its checkers runs its plain server again: its old manifest would only mislead whoever reads the folder
async function removeStaleManifests(dir: string, kept: Readonly<Record<string, unknown>>): Promise<void> {
  for (const name of await readdir(dir)) if (MUX_FILE.test(name) && !Object.hasOwn(kept, name)) await rm(join(dir, name), { force: true });
}

// temp + rename, as the protocol files are: a run starting mid-write reads the old file or the new one, never half
async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: DIR_MODE });
  await rm(`${path}.tmp`, { force: true }); // a stale temp keeps its old mode: writeFile's mode applies only to a new file
  await writeFile(`${path}.tmp`, content, { mode: FILE_MODE });
  await replaceFile(`${path}.tmp`, path);
}

// The class only: an fs error's message holds the home's path
const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/** The workers' language-server plugins (#803): written on boot, on every Settings save and when a server's install settles; read by every
 * agent launch through dir(). */
export function createWorkerLsp(deps: WorkerLspDeps): WorkerLsp {
  const { home, log } = deps;
  const launchesOn = deps.launches ?? ((path: string) => workerLaunches(home, path, deps.arch ?? hostArch()));
  const written = new Map<string, string[]>(); // workspace -> its entries, as the last good write left them
  let chain: Promise<void> = Promise.resolve();
  // One workspace's servers, on the PATH the LSP host would use for it (#780): its own env's over the daemon's. A failure keeps its previous
  // folder and record
  const writeOne = async (config: Pick<Config, 'editor'>, workspace: Workspace): Promise<void> => {
    try {
      const dir = workerLspPath(home, workspace.name);
      const path = workspace.env.PATH ?? (deps.env ?? process.env).PATH ?? '';
      // every entry runs the bridge under node: a workspace without it gets no plugin, as one without servers
      const node = await absolute({ command: 'node', args: [] }, path);
      const files = node === undefined ? undefined : renderWorkerLsp(config, workspace.name, await launchesOn(path), { command: node.command, args: [BRIDGE_JS] }, dir);
      if (files === undefined) {
        written.delete(workspace.name); // before the folder goes: a launch in between must not name a folder that is gone
        await rm(dir, { recursive: true, force: true });
        return;
      }
      // #924: every agent's plugin files, each in its own format, so a run of any agent finds its own in the folder
      // The manifests before .lsp.json: a run starting mid-write never reads an entry whose manifest is not on disk
      for (const [name, manifest] of Object.entries(files.manifests)) await put(join(dir, name), `${JSON.stringify(manifest, null, 2)}\n`);
      for (const id of AGENT_IDS) for (const file of runners[id].lspPlugin(files.servers)) await put(join(dir, file.path), file.content);
      await removeStaleManifests(dir, files.manifests);
      written.set(workspace.name, serverNames(files));
    } catch (err) {
      log.error(`worker lsp ${workspace.name}: not written (${errorName(err)})`);
    }
  };
  // A folder no workspace of the config owns goes, an earlier boot's included
  const sweep = async (config: Pick<Config, 'comb'>): Promise<void> => {
    const names = new Set(config.comb.workspaces.map((w) => w.name));
    for (const name of [...written.keys()]) if (!names.has(name)) written.delete(name);
    const kept = new Set([...names].map((name) => encodeURIComponent(name)));
    for (const entry of await readdir(join(home, LSP_DIR))) if (!kept.has(entry)) await rm(join(home, LSP_DIR, entry), { recursive: true, force: true });
  };
  const writeAll = async (config: Pick<Config, 'comb' | 'editor'>): Promise<void> => {
    await mkdir(join(home, LSP_DIR), { recursive: true, mode: DIR_MODE });
    for (const workspace of config.comb.workspaces) await writeOne(config, workspace);
    await sweep(config);
  };
  return {
    // One write at a time, each from its own config: two saves in flight never leave the older plugin on disk
    write: (config) => {
      chain = chain.then(() => writeAll(config)).catch((err: unknown) => log.error(`worker lsp: not written (${errorName(err)})`));
      return chain;
    },
    dir: (workspace) => (written.has(workspace) ? workerLspPath(home, workspace) : undefined),
    servers: (workspace) => written.get(workspace) ?? [],
  };
}

/** run.spawned's lsp_servers (#803): the entries of the plugin the run's workspace had, which is what its launch read. A task's run goes by its
 * task's workspace, a local session by its activity's; [] for none. Absent for a run on a distro (#1348): its servers are looked up after this. */
export function runLspServers(lsp: Pick<WorkerLsp, 'servers'>, config: () => Pick<Config, 'comb'> | undefined): (state: State, worker: Worker) => { lsp_servers?: string[] } {
  return (state, worker) => {
    const activity = activityOfWorker(state, worker);
    if (activity?.machine?.startsWith(WSL_MACHINE_PREFIX)) return {};
    const current = config();
    const task = taskOfWorker(state, worker);
    const workspace = task === undefined ? activity?.workspace : current === undefined ? undefined : taskWorkspace(current, task)?.name;
    return { lsp_servers: workspace === undefined ? [] : lsp.servers(workspace) };
  };
}
