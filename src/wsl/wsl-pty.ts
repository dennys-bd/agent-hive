// A distro's ptys (#944): a RunSpec's files written through the distro's own fs, then the same ptyCommand line local runs get, started
// by wsl.exe in a pty of the Hive's. The host cannot reach the distro's disk with node:fs, and the distro cannot read the host's paths, so
// every path here is the distro's (machine.paths) and every value that is not one rides the env by name through WSLENV, never the argv.
import { AGENTS } from '../agents.js';
import { type AgentRole, CODEX_PLUGIN, machineCodexHome, machineRoles } from '../agents/codex-home.js';
import { copilotHomeOf } from '../agents/copilot-home.js';
import { runners } from '../agents/registry.js';
import type { AgentRun, McpServer } from '../agents/runner.js';
import { claudeEnvLine, commandShimsEnvFile } from '../command-shim.js';
import { PROMPTS_DIR } from '../hooks-settings.js';
import type { Machine, MachinePty, RunInputs, RunSpec } from '../machine.js';
import { requirePlainName } from '../machine-local-pty.js';
import type { Pty, PtyHost, SpawnPty } from '../pty-host.js';
import { argvSafe, ptyCommand, runTmpDir } from '../spawn.js';
import type { AgentId, PtyHandle, PtyHandlers, PtyLaunch } from '../types.js';
import type { DistroHome } from './distro-home.js';
import type { DistroLsp, DistroLspRun } from './distro-lsp.js';
import { stopInDistro } from './distro-stop.js';
import { wslArgv, wslEnv } from './wsl-exe.js';

export interface WslPtyDeps {
  command: readonly string[]; // wsl.exe and any leading args (a test's fake)
  distro: string;
  machine: Machine; // the distro's
  ptys: PtyHost; // the daemon's
  home: DistroHome;
  relayPort: number; // the distro reaches the Hive through the relay, never the daemon's own port
  secret: string; // the MCP config's header (#467)
  pluginDir(workspace: string, agent: AgentId): Promise<string>; // distroPluginDir, bound by the caller
  lsp(run: DistroLspRun): Promise<DistroLsp | undefined>; // distroLsp, bound by the caller: the run's language servers (#1348)
  hostEnv: NodeJS.ProcessEnv; // what wsl.exe itself starts with
  hostCwd: string; // where wsl.exe starts on the host: the distro's cwd means nothing to Windows, ptyCommand's own cd takes it there
}

const PRIVATE_DIR = 0o700;
const PRIVATE_FILE = 0o600; // the MCP config holds the secret, the protocol a workspace's lessons (#797)
const TMP_RM_RETRIES = 10; // as spawn-internal: a process of the run may still be writing its TMPDIR (#495)
const TMP_RM_RETRY_MS = 100;

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const RUNS_DIR = 'runs';
// An agent's line goes in a file (#1331): Windows takes 32,767 characters in a command line, and a session as a specialized agent, whose body
// is on the line, passes them
const RUN_SCRIPT = 'run.sh';
// The run's own files (#1330) are under the Hive's folder, not the run's temp folder: that one is TMPDIR, which everything the run starts writes to
const runDirOf = ({ machine, home }: Pick<WslPtyDeps, 'machine' | 'home'>, ptyId: string): string => machine.paths.join(home.root, RUNS_DIR, ptyId);

type AgentSpec = NonNullable<RunSpec['agent']>;
interface RunFile { path: string; text: string }
// Everything a run needs, settled before the first write: a refused input (a name, an env var, the distro) leaves the distro as it was
interface Plan { files: RunFile[]; argv: string[]; env: NodeJS.ProcessEnv }
interface Part { start: string[]; vars: Record<string, string>; path: string; files: RunFile[] } // start: what env runs in the distro

// A leftover of a run with this id goes first, so 'wx' makes the file anew with its own mode and never follows a planted symlink
async function writePrivate(machine: Machine, { path, text }: RunFile): Promise<void> {
  await machine.fs.rm(path, { force: true });
  await machine.fs.writeFile(path, text, { mode: PRIVATE_FILE, flag: 'wx' });
}

async function privateDir(machine: Machine, dir: string): Promise<void> {
  await machine.fs.mkdir(dir, { recursive: true, mode: PRIVATE_DIR });
  await machine.fs.chmod(dir, PRIVATE_DIR); // mkdir's mode applies only to a folder it makes
}

// wsl.exe's --exec runs no login shell, so ~/.local/bin, where Claude's installer puts it, is added here, in a terminal too
function distroPath(machine: Machine, spec: RunSpec): string {
  const info = machine.info();
  return [spec.env?.PATH ?? info.path, machine.paths.join(info.homedir, '.local', 'bin')].join(':');
}

interface PluginCopy { dir: string; roles: readonly AgentRole[] }

// The distro's copy of the plugin and, for a run that names them, its agents (#1331): read there, before the synchronous launch, so a name, a
// description, a role file and a body all come from one copy whose paths are the distro's
async function pluginCopy(deps: WslPtyDeps, { workspace }: RunSpec, { id, run }: AgentSpec): Promise<PluginCopy> {
  const dir = await deps.pluginDir(workspace, id);
  const needsRoles = id === 'codex' || run.specializedAgent !== undefined;
  return { dir, roles: needsRoles ? await machineRoles(deps.machine, dir) : [] };
}

// The server read the specialized agent from the host's render, where the plugin's folder is a host path (#1331): its words are taken again from
// the distro's copy. Its name, tools and model hold no path
function distroInputs(run: RunInputs, roles: readonly AgentRole[]): RunInputs {
  const asked = run.specializedAgent;
  if (asked === undefined) return run;
  const role = roles.find((r) => `${CODEX_PLUGIN}:${r.name}` === asked.name);
  if (role === undefined) throw new Error(`specialized agent ${asked.name} is no longer in the Hive plugin`); // launchRun's words
  return { ...run, specializedAgent: { ...asked, description: role.description, instructions: role.instructions } };
}

// #1331, #1332: the run starts with no login shell, so a CODEX_HOME or a COPILOT_HOME exported in ~/.profile reaches the helper and not the run,
// which would miss the plugin, the login or the trusted folders that are there. Laid over the workspace's own, so the run, the transcripts and
// the trust read name one folder
function homeVars(id: AgentId, { info, paths }: Pick<Machine, 'info' | 'paths'>): Record<string, string> {
  if (id === 'codex') return { CODEX_HOME: machineCodexHome(info(), paths) };
  return id === 'copilot' ? { COPILOT_HOME: copilotHomeOf(info(), paths) } : {};
}

interface FromDistro { copy: PluginCopy; lsp: DistroLsp | undefined }

// The prompt, the MCP config (none when the runner has none, #927), the protocol, #800's env file, the language servers' plugin (#1348) and the
// runner's own files (#1330), all at the distro's paths
function agentPart(deps: WslPtyDeps, spec: RunSpec, agent: AgentSpec, base: PtyLaunch, { copy, lsp }: FromDistro): Part {
  const { machine, home, relayPort: port } = deps;
  const { ptyId, cwd } = spec;
  const runner = runners[agent.id];
  const at = (name: string): string => machine.paths.join(home.root, PROMPTS_DIR, name);
  const server: McpServer = { port, ptyId, secret: deps.secret, withHive: agent.run.withHive, external: agent.run.external };
  const mcp = runner.mcpConfig(server);
  const promptFile = spec.prompt === undefined ? undefined : { path: at(`${spec.prompt.name}.md`), text: argvSafe(spec.prompt.text) };
  const mcpFile = mcp === '' ? undefined : { path: at(`${ptyId}.mcp.json`), text: mcp };
  const protocolFile = spec.protocol === undefined ? undefined : { path: at(`${ptyId}.protocol.md`), text: spec.protocol };
  const envFile = { path: commandShimsEnvFile(home.commandShims, ptyId, machine.paths), text: claudeEnvLine(home.commandShims, 'linux') };
  const protocol = protocolFile === undefined || spec.protocol === undefined ? {} : { protocolPath: protocolFile.path, protocolText: spec.protocol };
  const run: AgentRun = {
    ...distroInputs(agent.run, copy.roles), ptyId, cwd, port, paths: machine.paths, runDir: runDirOf(deps, ptyId), hooksPath: home.hooksPath,
    ...(mcpFile === undefined ? {} : { mcpPath: mcpFile.path }), pluginDir: copy.dir, ...(lsp === undefined ? {} : { lspPluginDir: lsp.dir }),
    ...(agent.id === 'codex' ? { roles: copy.roles } : {}), ...protocol,
  };
  const argv = agent.copy ? runner.copy(run, agent.copy.from, agent.copy.name) : runner.launch(run);
  if (argv === undefined) throw new Error(`${AGENTS[agent.id].label} cannot copy a session`);
  const promptFlag = runner.promptFlag === undefined ? {} : { promptFlag: runner.promptFlag };
  // the bare name, not agentCommand: that resolves a host .exe, while the distro's PATH finds its own claude
  const launch: PtyLaunch = { ...base, ...(promptFile === undefined ? {} : { promptPath: promptFile.path }), agent: { command: AGENTS[agent.id].command, argv, ...promptFlag } };
  const ownFiles = runner.runFiles(run).map(({ path, content }): RunFile => ({ path, text: content })); // e.g. Copilot's protocol, under run.runDir
  const script: RunFile = { path: machine.paths.join(run.runDir, RUN_SCRIPT), text: ptyCommand(launch) };
  const files = [promptFile, mcpFile, protocolFile, envFile, script, ...ownFiles, ...(lsp?.files ?? [])].filter((f): f is RunFile => f !== undefined);
  const vars = { CLAUDE_ENV_FILE: envFile.path, ...runner.runEnv(server, run), ...homeVars(agent.id, machine) };
  return { start: ['sh', script.path], vars, path: `${home.commandShims}:${distroPath(machine, spec)}`, files };
}

// The run's env as wslEnv carries it: no PATH (it rides env's argv, as the distro's own), a lent value last and only here
function runVars(deps: WslPtyDeps, spec: RunSpec, tmp: string, own: Record<string, string>): Record<string, string> {
  const { PATH: _path, ...env } = spec.env ?? {};
  const hive = { TERM: 'xterm-256color', TMPDIR: tmp, HIVE_PTY_ID: spec.ptyId, HIVE_PORT: String(deps.relayPort), HIVE_SECRET_FILE: deps.home.secretFile };
  return { ...hive, ...env, ...own, ...spec.lent };
}

async function requireDir(machine: Machine, cwd: string): Promise<void> {
  const stats = await machine.fs.stat(cwd);
  if (!stats.isDirectory()) throw new Error(`pty: not a folder: ${cwd}`);
}

const LSP_DIR = 'lsp'; // under the run's own folder, so it goes with the run

// What an agent's run reads in the distro before its synchronous launch
async function fromDistro(deps: WslPtyDeps, spec: RunSpec, agent: AgentSpec): Promise<FromDistro> {
  const dir = deps.machine.paths.join(runDirOf(deps, spec.ptyId), LSP_DIR);
  const [copy, lsp] = await Promise.all([
    pluginCopy(deps, spec, agent),
    deps.lsp({ agent: agent.id, workspace: spec.workspace, path: distroPath(deps.machine, spec), dir }),
  ]);
  return { copy, lsp };
}

async function planRun(deps: WslPtyDeps, spec: RunSpec, tmp: string): Promise<Plan> {
  requirePlainName(spec.ptyId);
  if (spec.prompt !== undefined) requirePlainName(spec.prompt.name);
  await requireDir(deps.machine, spec.cwd);
  const base: PtyLaunch = { ptyId: spec.ptyId, slug: spec.slug, cwd: spec.cwd, port: deps.relayPort, ...(spec.terminal ? { terminal: true as const } : {}), ...(spec.run ? { run: spec.run } : {}) };
  const part: Part = spec.agent === undefined
    ? { start: ['sh', '-c', ptyCommand(base)], vars: {}, path: distroPath(deps.machine, spec), files: [] }
    : agentPart(deps, spec, spec.agent, base, await fromDistro(deps, spec, spec.agent));
  const env = wslEnv(runVars(deps, spec, tmp, part.vars), deps.hostEnv);
  const { file, args } = wslArgv(deps.command, deps.distro, ['env', `PATH=${part.path}`, ...part.start]);
  return { files: part.files, argv: [file, ...args], env };
}

async function writeRun(machine: Machine, tmp: string, files: readonly RunFile[]): Promise<void> {
  await privateDir(machine, tmp);
  for (const dir of new Set(files.map((f) => machine.paths.dirname(f.path)))) await privateDir(machine, dir);
  // every write settled before a failure is thrown: a cleanup racing a write still under way would leave that file (the MCP secret) behind
  const results = await Promise.allSettled(files.map((f) => writePrivate(machine, f)));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed !== undefined) throw failed.reason;
}

function removeAll(machine: Machine, dirs: readonly string[], files: readonly string[], onError: PtyHandlers['onError']): void {
  for (const dir of dirs) machine.fs.rm(dir, { recursive: true, force: true, maxRetries: TMP_RM_RETRIES, retryDelay: TMP_RM_RETRY_MS }).catch((err: unknown) => onError(`run folder: ${errorMessage(err)}`));
  for (const file of files) machine.fs.rm(file, { force: true }).catch((err: unknown) => onError(`run file: ${errorMessage(err)}`));
}

/** The run's pty: started, one kill resolving on its exit, the exit reported once; its temp folder, its own folder and its env file go with it (#428, #1330, #800).
 * A start that fails once its plan passed removes everything the plan names, the prompts/ files too, whatever was written before the failure. */
function spawnRun(deps: WslPtyDeps, spec: RunSpec, handlers: PtyHandlers): PtyHandle {
  const { machine, ptys } = deps;
  const tmp = runTmpDir(spec.ptyId, machine.paths, machine.info().tmpdir);
  const own = [tmp, ...(spec.agent === undefined ? [] : [runDirOf(deps, spec.ptyId)])]; // the folders that go with the run (#428, #1330); a terminal has no files of its own
  const envFile = commandShimsEnvFile(deps.home.commandShims, spec.ptyId, machine.paths);
  let markGone: () => void = () => {};
  const gone = new Promise<void>((resolve) => { markGone = resolve; });
  let isExited = false;
  const exitOnce = (): void => {
    if (isExited) return;
    isExited = true;
    removeAll(machine, own, [envFile], handlers.onError);
    markGone();
    handlers.onExit();
  };
  let planned: Plan | undefined; // set only once the plan passed: before it, a refused name names no path to remove
  const started = planRun(deps, spec, tmp).then(async (plan) => {
    planned = plan;
    await writeRun(machine, tmp, plan.files);
    ptys.spawn(spec.ptyId, plan.argv, deps.hostCwd, plan.env, spec.terminal === undefined ? {} : spec.keep, spec.size);
    try {
      ptys.subscribe(spec.ptyId, () => {}, exitOnce);
    } catch (err) {
      ptys.kill(spec.ptyId); // a pty nobody hears the exit of would outlive its rejected start, unkillable through this handle
      throw err;
    }
  }).catch((err: unknown) => {
    if (planned !== undefined) removeAll(machine, own, planned.files.map((f) => f.path), handlers.onError);
    throw err;
  });
  // #971: what a command started in the distro ends before its pty does. A failure is told and the pty is killed all the same
  const endTree = (): Promise<void> => stopInDistro(machine, spec.ptyId).catch((err: unknown) =>
    handlers.onError(`processes of the command may still run in ${deps.distro}: ${errorMessage(err)}`));
  let killing: Promise<void> | undefined;
  const kill = (): Promise<void> => {
    killing ??= started.then(async () => {
      if (spec.run?.endTree) await ptys.killWith(spec.ptyId, endTree).catch((err: unknown) => handlers.onError(`stop: ${errorMessage(err)}`));
      else ptys.kill(spec.ptyId);
      return gone;
    }, () => undefined);
    return killing;
  };
  return { started, kill };
}

export function createWslPty(deps: WslPtyDeps): MachinePty {
  const { ptys } = deps;
  return {
    spawn: (spec, handlers) => spawnRun(deps, spec, handlers),
    write: (id, data) => ptys.write(id, data),
    resize: (id, cols, rows, redraw) => ptys.resize(id, cols, rows, redraw),
    subscribe: (id, onData, onExit) => ptys.subscribe(id, onData, onExit),
    kill: (id) => ptys.kill(id),
    pid: () => undefined, // wsl.exe's pid on the host, not the distro shell's: nothing read under it would be the run's
    has: (id) => ptys.has(id),
    adopt: (id, pty) => ptys.adopt(id, pty),
    forget: (id) => ptys.forget(id),
  };
}

const OSC_TITLE = '\x1b]0;';
const TITLE_WINDOW = 4096; // ConPTY's title comes with its screen setup, first; past this head the stream goes out untouched
// biome-ignore lint/suspicious/noControlCharactersInRegex: an OSC sequence is control characters
const WHOLE_TITLE = /\x1b\]0;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: an OSC sequence is control characters
const OPEN_TITLE = /\x1b\]0;[^\x07\x1b]*\x1b?$/;
const isWslExe = (file: string): boolean => (file.split(/[\\/]/).at(-1) ?? '').toLowerCase() === 'wsl.exe';

// Where a title that may still name wsl.exe starts at the end of `text`: an open OSC 0, or a piece of its opener; text.length if none
function openTitleAt(text: string): number {
  const open = OPEN_TITLE.exec(text);
  if (open !== null) return open.index;
  for (let k = OSC_TITLE.length - 1; k > 0; k -= 1) if (text.endsWith(OSC_TITLE.slice(0, k))) return text.length - k;
  return text.length;
}

// The first wsl.exe title in `text` cut out, every byte around it kept; undefined when there is none
function withoutTitle(text: string): string | undefined {
  const title = [...text.matchAll(WHOLE_TITLE)].find((m) => m[1]?.toLowerCase().includes('wsl.exe'));
  return title === undefined ? undefined : text.slice(0, title.index) + text.slice(title.index + title[0].length);
}

// ConPTY opens a pty's stream with its window title, the program's path: for wsl.exe, a host path the distro's run never printed. Only a
// possible title is held back, so a head with no title (a prompt waiting for a key) is never delayed
function titleless(pty: Pty): Pty {
  const listeners: ((data: string) => void)[] = [];
  let pending: string | undefined = ''; // undefined: the head is done, everything passes
  let sent = 0;
  const send = (data: string): void => { if (data !== '') for (const l of listeners) l(data); };
  const pass = (data: string): void => { pending = undefined; send(data); };
  pty.onData((chunk) => {
    if (pending === undefined) return send(chunk);
    const seen = pending + chunk;
    const cut = withoutTitle(seen);
    if (cut !== undefined) return pass(cut);
    const at = openTitleAt(seen);
    if (sent + seen.length >= TITLE_WINDOW) return pass(seen);
    send(seen.slice(0, at));
    sent += at;
    pending = seen.slice(at);
  });
  return {
    onData: (listener) => { listeners.push(listener); },
    onExit: (listener) => pty.onExit((event) => {
      pass(pending ?? ''); // a stream that ended inside an open title still shows what it sent
      listener(event);
    }),
    write: (data) => pty.write(data),
    resize: (cols, rows) => pty.resize(cols, rows),
    kill: () => pty.kill(),
    get pid() { return pty.pid; },
  };
}

/** `spawnPty` with ConPTY's opening title dropped from a wsl.exe pty's output; every other pty as it is. */
export const withoutConptyTitle = (spawnPty: SpawnPty): SpawnPty => (file, args, options) => {
  const pty = spawnPty(file, args, options);
  return isWslExe(file) ? titleless(pty) : pty;
};
