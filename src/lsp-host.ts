// The daemon's language servers (#780) and the checkers' own (#782): one process per (machine, activity folder, server binary), run on the activity's machine from what is installed there (#1347), started when a page's
// socket asks for it if the server is installed (or the project has its own copy of a checker), its runtime on PATH and the workspace in its scope; stopped LSP_IDLE_MS after its last client, on remove and with the
// Hive. Its clients are the editor pages' sockets and the workers' bridges (F5F62API-2, through the worker route): both share the one process,
// and the idle stop counts both, so it runs until the last page and the last worker have gone. The JSON server gets SchemaStore's file name → schema associations (#794). The folder is the activity's as activityFolders resolves it: the worktree, else the workspace.
import { liveTarget } from './activity-routes.js';
import { checkerArgs, checkerOfServer, checkerOn } from './checkers.js';
import { taskWorkspace, workspaceByName } from './config.js';
import { distroDirs } from './agents.js';
import { type ConsoleStore, lspChannel } from './console.js';
import { type ExecHost, findCandidate } from './formatter-detect.js';
import { HOST } from './host-fs.js';
import type { CatalogLoad, SchemaCatalog } from './json-schemas.js';
import type { Logger } from './log.js';
import { type Machine, MachineError, type MachineFor } from './machine.js';
import { NOT_SUPPORTED } from './machines.js';
import { type Arch, inScope, isServerId, type Launch, languagesOfServer, type ServerDef, serverDef } from './languages.js';
import { configurationOf } from './lsp-answers.js';
import { createLspProcess, type LspPeer, type LspProcess, type ProcessSpec } from './lsp-process.js';
import { activityFolders } from './server-files.js';
import { distroRoot } from './wsl/distro-home.js';
import { withoutHiveEnv } from './spawn.js';
import { hiveLaunch, hostArch, type LspDisk } from './worker-lsp.js';
import { type Config, LSP_CLOSE, LSP_IDLE_MS, type LspHello, type MachineId, type ServerId, type State, WSL_MACHINE_PREFIX } from './types.js';

export interface HostSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code: number, reason: string): void;
  // Overloads, not one loose listener type: a ws WebSocket and the tests' fake both satisfy them without `any`
  on(event: 'message', listener: (raw: Buffer, isBinary: boolean) => void): unknown;
  on(event: 'close' | 'error', listener: () => void): unknown;
}
export interface LspHostDeps {
  home: string;
  consoleStore: Pick<ConsoleStore, 'begin' | 'append' | 'end'>;
  live(): { config: Config; state: State } | undefined;
  machineFor: MachineFor; // #161: the activity's machine resolves the folder and runs the server
  idleMs?: number;
  arch?: Arch;
  env?: NodeJS.ProcessEnv; // the daemon's; the workspace's goes on top
  log?: Pick<Logger, 'error'>; // default: stderr
  schemas: SchemaCatalog; // SchemaStore's catalog (#794), one per boot: the JSON server's file name → schema associations
}
export interface LspHost {
  attach(socket: HostSocket, activityId: string, server: string, binary: string): Promise<void>;
  stopServer(id: ServerId, machine: MachineId): Promise<void>; // that machine's alone (#1347); its clients close as the server being gone (4404), not as an ordinary stop
  stopAll(): Promise<void>;
}

const OPEN = 1;
type Spec = Omit<ProcessSpec, 'consoleStore' | 'onGone'>;
type Resolved = { key: string; server: ServerId; spec: Spec } | { code: number; reason: string };
const refused = (reason: string): Resolved => ({ code: LSP_CLOSE.refused, reason });
// #932: a machine that runs no long-lived process, or none at all: the file has no server there, as one off in its
// workspace, so the page shows nothing; no console run, no error bar
const isNoProcess = (err: unknown): boolean => err instanceof MachineError && (err.code === NOT_SUPPORTED || err.code === MachineError.UNAVAILABLE);
const NO_PROCESS = { code: LSP_CLOSE.outOfScope, reason: 'no language server on this machine' };

type Editor = Config['editor'];

// Whether a server may run in the workspace (#780, #782): a language's server by its languages' scopes, a checker's by its switch and scope
function isOn(editor: Editor, id: ServerId, workspace: string): boolean {
  const checker = checkerOfServer(id);
  if (checker !== undefined) return checker.languages.some((l) => checkerOn(editor, l, checker.id, workspace));
  return languagesOfServer(id).some((l) => inScope(editor.languages[l]?.server?.workspaces ?? 'all', workspace));
}

const JSON_BINARY = 'vscode-json-language-server';

// The JSON server knows a file name's schema only from its client (#794); without the catalog it still checks syntax, and the run says why
const jsonSchemas = (loaded: CatalogLoad): Pick<ProcessSpec, 'afterInitialized' | 'notice'> => ('failure' in loaded
  ? { notice: `JSON schemas unavailable: ${loaded.failure}` }
  : { afterInitialized: [{ method: 'json/schemaAssociations', params: loaded.associations }] });

/** Where a server is looked for and runs (#1347): this computer, or the activity's distro. All that differs between the two is here. */
interface ServerPlace {
  home: string; // what holds editor/servers
  arch: Arch;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  disk?: LspDisk; // absent: the host's
  project: ExecHost; // where a checker's project copy is looked for
}

// A distro's info() throws before its helper's hello, so the folder's realpath, which waits for it, runs first. Its env has nothing of the
// daemon's, which is Windows': its own folders on PATH, so a Windows node is never taken for its, and an empty GH_TOKEN, since the machine
// lends the chosen account's to a call that names none
function placeOf(deps: LspHostDeps, machine: Machine, workspaceEnv: Record<string, string>): ServerPlace {
  if (!machine.id.startsWith(WSL_MACHINE_PREFIX)) {
    return { home: deps.home, arch: deps.arch ?? hostArch(), platform: process.platform, env: { ...withoutHiveEnv(deps.env ?? process.env), ...workspaceEnv }, project: HOST };
  }
  const { arch, homedir, path } = machine.info();
  const PATH = distroDirs(workspaceEnv.PATH ?? path, homedir).join(':');
  return { home: distroRoot(machine), arch: arch === 'arm64' ? 'arm64' : 'x64', platform: 'linux', env: { GH_TOKEN: '', ...workspaceEnv, PATH }, disk: machine, project: machine };
}

// What runs (#780, #782): a checker's own copy in the project wins; else the Hive's install, or a system server's tool on PATH, its runtime
// found (hiveLaunch, shared with the workers' plugins, #803)
async function launchOf(place: ServerPlace, server: ServerDef, binary: string, root: string): Promise<Launch | { code: number; reason: string }> {
  const checker = checkerOfServer(server.id);
  const own = checker?.launchesProject ? await findCandidate(place.project, checker.project, root, '') : undefined;
  if (own !== undefined) return { command: own, args: [...server.args] };
  const launch = await hiveLaunch(place.home, server, binary, place.env.PATH ?? '', place.arch, place.platform, place.disk);
  return 'reason' in launch ? { code: LSP_CLOSE.absent, reason: launch.reason } : launch;
}

// The process a socket asks for, or why not: the checks the spec lists, in order
async function resolve(deps: LspHostDeps, activityId: string, id: string, binary: string, isRunning: (key: string) => boolean): Promise<Resolved> {
  const live = deps.live();
  if (live === undefined) return refused('the Hive is not configured');
  if (!isServerId(id)) return refused(`${id} is not a language server`);
  const server = serverDef(id);
  if (!server.binaries.includes(binary)) return refused(`${id} has no binary ${binary}`);
  const target = liveTarget(live.state, activityId);
  if ('status' in target) return refused(target.message);
  const machine = deps.machineFor(target.activity); // #161, #1347: the folder, the server and its process are the activity's machine's
  const folders = activityFolders(live.config, target, machine.paths);
  if ('status' in folders) return refused(folders.message);
  const workspace = target.task ? taskWorkspace(live.config, target.task) : workspaceByName(live.config, target.activity.workspace);
  if (workspace === undefined) return refused('no workspace');
  if (!isOn(live.config.editor, id, workspace.name)) return { code: LSP_CLOSE.outOfScope, reason: `${id} is off in ${workspace.name}` };
  const root = await machine.fs.realpath(folders.worktree ?? folders.workspace); // a server reports real paths: the page's URIs must match them
  const place = placeOf(deps, machine, workspace.env);
  const launch = await launchOf(place, server, binary, root);
  if ('code' in launch) return launch;
  const checker = checkerOfServer(id);
  const extra = checker === undefined ? [] : checkerArgs(live.config.editor, checker);
  const args = [...launch.args, ...extra];
  const shown = [binary, ...launch.args.filter((arg) => !arg.startsWith('/'))].join(' '); // the user's extra args may hold a token: never in a console header
  const label = target.task ? `#${target.task.item.id}` : workspace.name;
  const configuration = configurationOf(id, root);
  const settings = configuration === undefined ? {} : { configuration };
  const key = [machine.id, root, binary, ...extra].join('\0'); // two distros can hold the same path; new args, a new process
  // Only a start waits for the catalog (bounded by its timeout): a running server already has what it got
  const schemas = binary === JSON_BINARY && !isRunning(key) ? jsonSchemas(await deps.schemas.load()) : {};
  const { env, platform } = place;
  return { key, server: id, spec: { command: launch.command, args, machine, platform, cwd: root, env, root, shown, channel: lspChannel(workspace.name, id), label, ...settings, ...schemas } };
}

interface Entry { proc: LspProcess; server: ServerId; machine: MachineId }
const REMOVED = { code: LSP_CLOSE.absent, reason: 'removed' };
// The keys of a server's processes on one machine (#1347): another's run from another folder
const keysOf = (entries: ReadonlyMap<string, Entry>, id: ServerId, machine: MachineId): string[] =>
  [...entries].filter(([, e]) => e.server === id && e.machine === machine).map(([key]) => key);

/** The daemon's language servers (#780). */
export function createLspHost(deps: LspHostDeps): LspHost {
  const entries = new Map<string, Entry>();
  const idles = new Map<string, NodeJS.Timeout>();
  const forget = (key: string): void => { entries.delete(key); clearTimeout(idles.get(key)); idles.delete(key); };
  const stopKey = async (key: string, closing?: { code: number; reason: string }): Promise<void> => { const entry = entries.get(key); forget(key); await entry?.proc.stop(closing); };
  const start = (key: string, server: ServerId, spec: Spec): LspProcess => {
    const proc = createLspProcess({ ...spec, consoleStore: deps.consoleStore, onGone: () => { if (entries.get(key)?.proc === proc) forget(key); } });
    entries.set(key, { proc, server, machine: spec.machine.id });
    return proc;
  };
  const connect = (socket: HostSocket, key: string, proc: LspProcess, root: string): void => {
    clearTimeout(idles.get(key));
    idles.delete(key);
    const peer: LspPeer = { send: (message) => socket.send(JSON.stringify(message)), close: (code, reason) => socket.close(code, reason) };
    proc.join(peer);
    socket.send(JSON.stringify({ root, log: proc.log } satisfies LspHello));
    socket.on('message', (raw: Buffer, isBinary: boolean) => {
      if (isBinary) return;
      try { proc.fromPeer(peer, JSON.parse(raw.toString())); } catch { return; } // a frame that is not JSON is dropped, the socket kept
    });
    socket.on('close', () => {
      if (proc.leave(peer) === 0 && entries.get(key)?.proc === proc) idles.set(key, setTimeout(() => void stopKey(key), deps.idleMs ?? LSP_IDLE_MS));
    });
    socket.on('error', () => undefined); // ws closes the socket itself; an 'error' without a listener would throw in the daemon
  };
  return {
    async attach(socket, activityId, server, binary) {
      // resolve touches the disk (realpath, installed.json, PATH): a throw there must close this socket, never reject into the daemon
      const resolved = await resolve(deps, activityId, server, binary, (key) => entries.has(key)).catch((err: unknown): Resolved => {
        if (isNoProcess(err)) return NO_PROCESS;
        (deps.log ?? console).error(`language server ${server} could not start: ${err instanceof Error ? err.message : String(err)}`);
        return refused(`${server} could not start`);
      });
      if (socket.readyState !== OPEN) return; // the page left while the checks ran
      if ('code' in resolved) return socket.close(resolved.code, resolved.reason);
      let proc: LspProcess;
      try {
        proc = entries.get(resolved.key)?.proc ?? start(resolved.key, resolved.server, resolved.spec);
      } catch (err) {
        if (!isNoProcess(err)) throw err; // any other spawn failure is reported as before
        return socket.close(NO_PROCESS.code, NO_PROCESS.reason);
      }
      connect(socket, resolved.key, proc, resolved.spec.root);
    },
    stopServer: async (id, machine) => { await Promise.all(keysOf(entries, id, machine).map((key) => stopKey(key, REMOVED))); },
    stopAll: async () => { await Promise.all([...entries.keys()].map((key) => stopKey(key))); },
  };
}
