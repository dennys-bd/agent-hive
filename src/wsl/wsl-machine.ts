// The machine of a wsl:<distro> id (#945, node 5.3 of #942): one object a caller keeps across restarts, whose every call waits for the
// distro's helper and goes to the link it is on now. The start (probe, install, helper, hello, relay, the Hive's folder) is one promise
// shared by every call that arrives during it (decision 1): a failed start leaves nothing behind, and an ended helper is started again by
// the next call (decision 13). No timeout of its own on any call: only the start is bounded (decision 2).
import { type Machine, MachineError, type MachineInfo, type MachinePty, type MachineWatcher, pathsOf, toMachineError } from '../machine.js';
import { muxChild } from '../machine-child.js';
import type { PluginRender } from '../plugin-render.js';
import type { PtyHost } from '../pty-host.js';
import { answerRelay } from '../relay/relay-answer.js';
import { createMuxMachine } from '../remote/machine-client.js';
import { type AgentId, type EditorConfig, type Language, WSL_MACHINE_PREFIX } from '../types.js';
import { distroPluginDir, prepareDistroHome, syncDistroHooks } from './distro-home.js';
import { distroLsp, muxCopy } from './distro-lsp.js';
import { type DistroTools, readDistroTools } from './distro-tools.js';
import { BUNDLE_MAX, CLOSED, HELPER_FAILED, helperHash, installHelper, probeHelper, type RunProbe, type SpawnChild, startReason, unavailable } from './helper-install.js';
import { type HelperLink, startLink } from './helper-link.js';
import type { NodeStore } from './hive-node.js';
import type { HelperHello } from './helper-main.js';
import { createMachineNode, type MachineNode } from './machine-node.js';
import { stableFs } from './stable-fs.js';
import { type RunFile, wslExec } from './wsl-exe.js';
import { createWslPty } from './wsl-pty.js';

export const HELLO_TIMEOUT_MS = 30_000; // the probe, the install and the hello together: a cold distro's boot is the one wait the machine owns
export const STARTING = 'starting'; // info() before the first hello
const GH_TOKEN = 'GH_TOKEN';

export interface WslMachineDeps {
  command: readonly string[]; // wsl.exe and any leading args (a test's fake)
  run: RunFile;
  spawn: SpawnChild;
  env: NodeJS.ProcessEnv; // the host's: what wsl.exe itself starts with
  helperFile: string; // the packaged dist/wsl-helper.mjs, read on the host
  node: string; // the distro's node command, found on its login PATH
  hiveNodes: NodeStore; // the server's one store (#1314): the archive, and each distro's job
  isUsed(distro: string): boolean; // a saved workspace is on it, from the live config: only then does a call bring the Hive's Node
  hivePort(): number; // what the relay repeats a request against
  secret: string; // this boot's: hive.secret's header line and the MCP config
  shimWords(): readonly string[];
  language(): Language;
  claudePlanSidebar(): boolean; // #1261: the live config's
  editor(): EditorConfig | undefined; // the live config's: which language servers and checkers a run gets (#1348)
  lspMuxFile: string; // the packaged dist/wsl-lsp-mux.mjs, read on the host
  plugins: Pick<PluginRender, 'dir'>;
  host: Machine;
  ptys: PtyHost; // the daemon's
  hostCwd: string; // where a pty's wsl.exe starts on the host
  lend(): Promise<Record<string, string>>; // the chosen GitHub account's env (ghEnvOf), read per call; {} with none chosen, so the distro's own gh login answers (#1329)
  log(line: string): void;
  helloTimeoutMs?: number; // HELLO_TIMEOUT_MS; a test's is short
}

/** A distro's machine (decision 14): close() is the quit's, after which every call rejects with closed. wslVersion() (#946): the last
 *  hello's, null before the first; GET /machines reads it after a call that waited for the helper. hiveNode() (#1314): the version of the
 *  Hive's own Node when the last helper runs on it. readTools() (#1324): what the distro has now, read without the helper and starting none;
 *  undefined when it could not be read. isConnected() (#982): whether a helper's link is open now; it starts nothing, so a read that must
 *  not wake the distro asks it right before each call. */
export type WslMachine = Machine & {
  close(): void; wslVersion(): WslVersion; whenReady(): Promise<void>; hiveNode(): string | undefined; readTools(): Promise<DistroTools | undefined>;
  isConnected(): boolean;
};

type WslVersion = 1 | 2 | null;
interface Live { link: HelperLink; machine: Machine; pty: MachinePty; info: MachineInfo; wslVersion: WslVersion; probe: RunProbe }
interface Bundle { hash: string; bytes: Buffer }
interface StartContext { id: string; deps: WslMachineDeps & { distro: string }; stable: Machine; closing: AbortSignal; node: MachineNode; bundle(): Promise<Bundle> }

// After the hello (decision 10): the relay answered against the Hive's port, the Hive's folder rendered for the port the helper listens on,
// and the distro's pty (#944) over that folder. The pty and the plugin copy get the stable machine: distro-home keys its queue by identity
async function joined({ id, deps, stable }: StartContext, link: HelperLink, hello: HelperHello, probe: RunProbe): Promise<Live> {
  answerRelay(link.mux, { port: deps.hivePort() });
  const machine = createMuxMachine(link.mux, { id, pty: stable.pty, info: hello.info });
  const secretLine = `x-hive-secret: ${deps.secret}`;
  const home = await prepareDistroHome(machine, deps.host, {
    relayPort: hello.relayPort, secretLine, shimWords: deps.shimWords(), language: deps.language(), planSidebar: deps.claudePlanSidebar(),
  });
  // wsl-pty asks for it before each agent run and never for a terminal: where the run's settings file is synced too (#1261)
  const pluginDir = async (workspace: string, agent: AgentId): Promise<string> => {
    await syncDistroHooks(stable, hello.relayPort, deps.claudePlanSidebar());
    return distroPluginDir(stable, deps.host, deps.plugins, workspace, agent);
  };
  const muxFile = muxCopy(stable, deps.host, deps.lspMuxFile); // per helper start, so an updated Hive's mux replaces the older copy
  const hiveNode = (): string | undefined => (probe.isHiveNode ? probe.node : undefined);
  const pty = createWslPty({
    command: deps.command, distro: deps.distro, machine: stable, ptys: deps.ptys, home, relayPort: hello.relayPort, secret: deps.secret,
    pluginDir, lsp: (run) => distroLsp({ machine: stable, editor: deps.editor, muxFile, log: deps.log, hiveNode }, run), hostEnv: deps.env, hostCwd: deps.hostCwd,
  });
  // the hello crosses a pipe: anything but 1 or 2 is no version the page can show
  const wslVersion = hello.wslVersion === 1 || hello.wslVersion === 2 ? hello.wslVersion : null;
  return { link, machine, pty, info: hello.info, wslVersion, probe };
}

// Probe, install and hello under one timeout, which close() also ends; each step is one wsl.exe call, so a failure names its step
async function startLive(ctx: StartContext): Promise<Live> {
  const { id, deps } = ctx;
  const signal = AbortSignal.any([ctx.closing, AbortSignal.timeout(deps.helloTimeoutMs ?? HELLO_TIMEOUT_MS)]);
  const { hash, bytes } = await ctx.bundle();
  const probe = await probeHelper(wslExec(deps, deps.distro), deps.node, hash, deps.hiveNodes.pin.version, signal);
  if ('reason' in probe) throw unavailable(id, probe.reason);
  if ('bring' in probe) throw unavailable(id, ctx.node.missing(probe));
  if (!probe.isInstalled) {
    await installHelper(deps, probe.folder, hash, bytes, signal).catch((err: unknown) => { throw unavailable(id, startReason(err), err); });
  }
  const link = startLink({ ...deps, node: probe.node }, id, probe.folder, hash, signal);
  const hello = await link.hello;
  try {
    return await joined(ctx, link, hello, probe);
  } catch (err) {
    link.stop();
    throw err;
  }
}

// Read per call, never held (decision 3). A chosen account with no stored token lends nothing, and the log says so, never a value
async function lent(deps: Pick<WslMachineDeps, 'lend' | 'log'>, distro: string): Promise<Record<string, string>> {
  try {
    return await deps.lend();
  } catch {
    deps.log(`wsl ${distro}: the chosen GitHub account has no token to lend`);
    return {};
  }
}

// A caller's own GH_TOKEN wins (decision 4). Nothing lent and no env of the caller's stays no env: the helper's own is then used whole
const withLent = (env: NodeJS.ProcessEnv | undefined, token: Record<string, string>): NodeJS.ProcessEnv | undefined =>
  env?.[GH_TOKEN] !== undefined || Object.keys(token).length === 0 ? env : { ...env, ...token };

// The helper's own PATH is as old as its start: once a read has answered (#1324), its PATH goes under every call that names none
const withPath = (env: NodeJS.ProcessEnv | undefined, path: string | undefined): NodeJS.ProcessEnv | undefined =>
  path === undefined || env?.PATH !== undefined ? env : { ...env, PATH: path };

const asUnavailable = (id: string, err: unknown): MachineError =>
  err instanceof MachineError && err.code === MachineError.UNAVAILABLE ? err : unavailable(id, HELPER_FAILED, err);

// A start that fails reaches onError once (#935's contract); after close() neither callback fires
function watchOn(on: () => Promise<Machine>, path: string, options: { recursive: boolean }, onEvent: (filename: string | null) => void, onError: (err: MachineError) => void): MachineWatcher {
  let inner: MachineWatcher | undefined;
  let isClosed = false;
  on().then((machine) => {
    if (!isClosed) inner = machine.watch(path, options, onEvent, onError);
  }, (err: unknown) => {
    if (!isClosed) onError(toMachineError(err)); // ready() rejects with the start's MachineError already
  });
  return { close: () => { isClosed = true; inner?.close(); } };
}

// spawn waits for the start, then hands the spec on with the token lent; the sync members are the daemon's PtyHost, as #944's are. pid:
// wsl.exe's on the host, never the distro shell's, so none (#944)
function stablePty(ready: () => Promise<Live>, token: () => Promise<Record<string, string>>, ptys: PtyHost): MachinePty {
  return {
    spawn: (spec, handlers) => {
      const inner = ready().then(async (live) => live.pty.spawn({ ...spec, lent: { ...(await token()), ...spec.lent } }, handlers));
      let killing: Promise<void> | undefined;
      return {
        started: inner.then((handle) => handle.started),
        kill: () => {
          killing ??= inner.then((handle) => handle.kill(), () => undefined);
          return killing;
        },
      };
    },
    write: (ptyId, data) => ptys.write(ptyId, data),
    resize: (ptyId, cols, rows, redraw) => ptys.resize(ptyId, cols, rows, redraw),
    subscribe: (ptyId, onData, onExit) => ptys.subscribe(ptyId, onData, onExit),
    kill: (ptyId) => ptys.kill(ptyId),
    pid: () => undefined,
    has: (ptyId) => ptys.has(ptyId),
    adopt: (ptyId, pty) => ptys.adopt(ptyId, pty),
    forget: (ptyId) => ptys.forget(ptyId),
  };
}

// Every member but info and close (decision 11): each waits for the helper; exec, run and process get the lent token and the last read's PATH
function members(id: string, ready: () => Promise<Live>, token: () => Promise<Record<string, string>>, path: () => string | undefined, ptys: PtyHost): Omit<Machine, 'info'> {
  const on = async (): Promise<Machine> => (await ready()).machine;
  const laid = async (env: NodeJS.ProcessEnv | undefined): Promise<NodeJS.ProcessEnv | undefined> => withPath(withLent(env, await token()), path());
  return {
    id, paths: pathsOf('linux'), fs: stableFs(on),
    exec: async (file, args, opts = {}) => {
      const machine = await on();
      const env = await laid(opts.env);
      return machine.exec(file, args, env === undefined ? opts : { ...opts, env });
    },
    run: async (p) => {
      const machine = await on();
      return machine.run({ ...p, env: (await laid(p.env)) ?? p.env });
    },
    watch: (path, options, onEvent, onError) => watchOn(on, path, options, onEvent, onError),
    pty: stablePty(ready, token, ptys),
    // answered at once, its streams waiting for the helper (#1345). A caller's empty GH_TOKEN is its own too: the way to run without one
    process: (command, args, options) => muxChild(async () => (await ready()).link.mux, command, args,
      async () => ({ ...options, env: (await laid(options.env)) ?? options.env })),
  };
}

export function createWslMachine(distro: string, deps: WslMachineDeps): WslMachine {
  const id = `${WSL_MACHINE_PREFIX}${distro}`;
  const closing = new AbortController();
  let current: Live | undefined;
  let lastInfo: MachineInfo | undefined;
  let lastVersion: WslVersion = null;
  let seen: DistroTools | undefined; // the last read's (#1324), over the hello's facts until a newer hello
  let starting: Promise<Live> | undefined;
  let bundle: Promise<Bundle> | undefined;
  const node = createMachineNode({ id, install: { ...deps, distro }, store: deps.hiveNodes, isUsed: () => deps.isUsed(distro), closing: closing.signal, log: deps.log });
  let lastProbe: RunProbe | undefined;
  // the hash is read once per machine (decision 8); a read that failed is read again by the next start
  const readBundle = (): Promise<Bundle> => {
    bundle ??= deps.host.fs.readFile(deps.helperFile, { maxBytes: BUNDLE_MAX }).then((bytes) => ({ hash: helperHash(bytes), bytes }));
    return bundle.catch((err: unknown) => { bundle = undefined; throw err; });
  };
  const adopt = (live: Live): Live => {
    starting = undefined;
    if (closing.signal.aborted) {
      live.link.stop();
      throw unavailable(id, CLOSED);
    }
    current = live;
    lastInfo = live.info;
    lastVersion = live.wslVersion;
    lastProbe = live.probe;
    node.started(live.probe);
    seen = undefined; // the new helper looked just now
    return live;
  };
  const drop = (err: unknown): never => {
    starting = undefined;
    throw closing.signal.aborted ? unavailable(id, CLOSED, err) : asUnavailable(id, err);
  };
  const open = (): Live | undefined => (current !== undefined && !current.link.isEnded() ? current : undefined);
  const ready = (): Promise<Live> => {
    if (closing.signal.aborted) return Promise.reject(unavailable(id, CLOSED));
    const live = open();
    if (live !== undefined) return Promise.resolve(live);
    const held = node.held(); // #1314: its Node is on its way, or could not be brought: nothing is probed
    if (held !== undefined) return Promise.reject(unavailable(id, held));
    starting ??= startLive({ id, deps: { ...deps, distro }, stable, closing: closing.signal, node, bundle: readBundle }).then(adopt, drop);
    return starting;
  };
  const stable: WslMachine = {
    ...members(id, ready, () => lent(deps, distro), () => seen?.path, deps.ptys),
    // decision 12: the last hello's facts; before the first there is nothing true to answer, so it starts the helper and refuses
    info: () => {
      if (closing.signal.aborted) throw unavailable(id, CLOSED); // a closed machine's last facts are no longer true
      if (lastInfo !== undefined) return seen === undefined ? lastInfo : { ...lastInfo, agents: seen.agents, path: seen.path };
      void ready().catch(() => undefined); // the failure is the next call's to report
      throw unavailable(id, STARTING);
    },
    wslVersion: () => lastVersion, // never starts the helper: a caller that needs it fresh makes a call first (#946 decision 6)
    isConnected: () => open() !== undefined,
    health: async (asked, opts) => open()?.machine.health?.(asked, opts), // #979: never ready(), which would start the distro for a sample
    endProcess: async (target, asked, opts) => open()?.machine.endProcess?.(target, asked, opts), // #981: a distro that stopped has nothing left to end
    whenReady: () => node.whenReady(ready),
    hiveNode: () => (lastProbe?.isHiveNode ? lastProbe.nodeVersion : undefined),
    readTools: async () => {
      if (closing.signal.aborted) return undefined;
      const read = await readDistroTools(wslExec(deps, distro));
      if (closing.signal.aborted) return undefined;
      if (read === undefined) deps.log(`wsl ${distro}: its tools could not be read`);
      else if (lastInfo !== undefined) seen = read; // before a hello there is nothing to correct, and the hello to come is newer
      return read;
    },
    close: () => {
      if (closing.signal.aborted) return;
      closing.abort(); // a start in flight ends too: its probe, install or hello wait
      current?.link.stop();
      current = undefined;
    },
  };
  return stable;
}

/** The registry's wsl factory (decision 15): win32 only. Elsewhere the registry answers not_windows before it would ask. */
export const wslFactory = (platform: NodeJS.Platform, deps: WslMachineDeps): ((distro: string) => WslMachine) | undefined =>
  platform === 'win32' ? (distro) => createWslMachine(distro, deps) : undefined;
