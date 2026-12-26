// The contract every coding agent's runner meets (#924): a plain object of pure functions, one per agent in registry.ts. Shared code reads an
// agent's flags, files and formats only through it; the agent's facts (label, command, subcommands, planLimits) stay in agents.ts, which the
// page reads too.
import type { GhToken } from '../github-token.js';
import type { Machine } from '../machine.js';
import type { ShimInstall } from '../shim.js';
import type { Credentials, HookPayload, LaunchArg, RateLimits } from '../types.js';
import type { TranscriptTurn } from '../usage.js';
import type { PlanLimitsDeps } from './claude-limits.js';
import type { AgentRole } from './codex-home.js';

export type { LaunchArg };

/** What a runner's accountEnv is given (#953): the name Config.accounts selects for the agent's provider (absent: the machine's login), a
 * reader of the credential store, called only by a runner that needs a token, and gh's login and token (#962), Copilot's with no selection. */
export interface AccountCtx { selected?: string; credentials(): Promise<Credentials>; machineGithub: Pick<GhToken, 'login' | 'token'> }

/** An external server as a run receives it (#333): in scope, switched on, its header value resolved from credentials.json. */
export type RunMcpServer =
  | { name: string; command: string; args: string[] }
  | { name: string; url: string; header?: { name: string; value: string } };

/** Everything a runner needs to render one run's argv after its command. */
export interface AgentRun {
  ptyId: string;
  cwd: string; // #927: the folder the run starts in: Codex trusts it up front, or its TUI opens on the folder-trust screen
  port: number; // #927: the Hive's port, which Codex's inline hooks and MCP url name (Claude's read hooks.json and its MCP file)
  paths: Machine['paths']; // #1330: the path flavour of the machine the run is on: every path of the run is joined with it, never with node:path
  runDir: string; // #1330: the run's own folder on that machine, absolute, removed with the run; every runFiles path is under it
  withHive: boolean; // #927: the run has the Hive's MCP server; every run the Hive launches does (#256), only the runners' own tests pass false
  external: readonly RunMcpServer[]; // #333: the external MCP servers of the run's workspace (Codex renders its -c overrides from the run)
  hooksPath: string;
  pluginDir: string; // #947: the machine fills it from RunSpec.workspace, so RunInputs omits it; the capture route sets its own
  roles?: readonly Pick<AgentRole, 'name' | 'description'>[]; // #1331: the plugin's agents as a distro's machine read them; absent: the runner reads pluginDir on this computer
  mcpPath?: string;
  lspPluginDir?: string; // #803, #947: the workspace's language-server plugin, filled as pluginDir is
  protocolPath?: string;
  protocolText?: string; // #927: protocolPath's content, read by the shared spawn, for an agent that takes the protocol as text (Codex)
  notice?: string; // #875: a copy's notice, for a runner whose copyNotice is 'instructions' (Copilot's one -i holds /fork)
  model?: string;
  session?: { id: string; resume: boolean }; // launch: resume continues the session, else it starts under this id. copy: the fork's new id (resume ignored)
  extraArgs: readonly string[]; // agentArgs[agent], then a free session's own args (#257)
  // #257: a plugin agent the session runs as: Claude gets the name, or a copy of it when it has tools (#758); Codex the instructions
  specializedAgent?: { name: string; description: string; instructions: string; tools?: readonly string[]; model?: string };
}

/** What a run's MCP config names (#99, #467): the Hive's server for this pty, or none for a local session (#587). */
export interface McpServer { port: number; ptyId: string; secret: string; withHive: boolean; external: readonly RunMcpServer[] }

/** One server of a workspace's language-server plugin (#803), the entry its file lists per server binary: moved from worker-lsp.ts as is.
 * env: what the process adds to Claude Code's own environment (F5F62API-1: the LSP mux runs under Electron's execPath as plain Node). */
export interface LspServerEntry { command: string; args: string[]; env?: Record<string, string>; extensionToLanguage: Record<string, string> }
/** A workspace's servers, each named after its binary (#803). */
export type LspServers = Readonly<Record<string, LspServerEntry>>;

/** One headless run (#330): no pty, no hook, no Hive MCP server; a prompt in on stdin and one answer out. Every path is inside `dir`, the
 * run's own temp folder, but `cwd`. `schema` is the answer's JSON Schema as text (Claude takes it inline, Copilot in its prompt: headlessPrompt), `schemaPath` the same text on disk (Codex). */
export interface HeadlessRun {
  dir: string;
  schema: string;
  schemaPath: string;
  answerPath: string; // where an agent that writes its last message to a file (Codex's -o) puts it
  paths: Machine['paths']; // #1333: the path flavour of the machine the run is on, as AgentRun's
  model?: string;
  cwd?: string; // #877: the worktree the run reads; absent = dir
  readOnlyTools?: true; // #877: the agent may read files, never write
  mcpConfig?: string; // #474: an MCP config file the run loads (the tester's Playwright MCP); only a runner with headlessMcp reads it
  allowedTools?: readonly string[]; // #474: the MCP tools the run may call without a prompt; a headless run cannot answer one
  outsideRepo?: true; // #474: cwd is no git repository (the judge's bundle); Codex adds its repo skip, Claude ignores it
}

export interface AgentRunner {
  hostEnv: readonly string[]; // what no child of the Hive may inherit from the process the Hive was started from; a name ending in * stands for every variable with that prefix
  promptFlag: string | undefined; // #873: the flag ptyCommand puts the prompt behind (Copilot takes no positional prompt: -i); undefined = the last word
  launch(run: AgentRun): LaunchArg[];
  copy(run: AgentRun, from: string, name?: string): LaunchArg[] | undefined;
  copyNotice: 'prompt' | 'instructions'; // #875: where spawnSession puts a copy's notice: its first prompt, or run.notice for runFiles
  clear(run: AgentRun): LaunchArg[] | undefined;
  headlessMcp: boolean; // #474: whether headless() passes HeadlessRun.mcpConfig on; the benchmark refuses a tester row whose agent cannot
  headless(run: HeadlessRun): string[]; // #330: the argv after the command; the prompt goes on stdin
  headlessAnswer(stdout: string, answerFile: string | undefined): string | undefined; // #330: the final message's text; answerFile: answerPath's content
  headlessPrompt(prompt: string, schema: string): string; // #877: what goes on stdin; an agent with no schema flag (Copilot) asks for the schema's JSON in it
  headlessEnv(run: HeadlessRun): Record<string, string>; // #877: laid over the run's env before the agent is looked up (Copilot's own home in run.dir); {} = none
  accountEnv(ctx: AccountCtx): Promise<{ env: Record<string, string>; account?: string }>; // #953: the run's account env and the account it names; { env: {} } = the machine's login
  strayPattern(ptyId: string): string; // #927: what killStray / isStrayAlive match in this agent's argv for the run of ptyId
  runEnv(server: McpServer, run: AgentRun): Record<string, string>; // #927: what the run's env carries for this agent, over the workspace's (the MCP secret for Codex); #873: the run, for a folder named after its pty id
  runFiles(run: AgentRun): { path: string; content: string }[]; // #873: absolute paths under run.runDir, which the spawn writes (0600, folders made) before the pty starts; [] = none
  // #928: the agent's hook as the reducer reads it, before anything else reads it; undefined drops it. The body is any local process's
  hookPayload(raw: HookPayload): HookPayload | undefined;
  prepareHome(home: string, port: number, planSidebar: boolean, install: ShimInstall | undefined): Promise<void>; // planSidebar (#1261): read by Claude's alone; install (#1319): undefined = no shell, so no shim
  mcpConfig(server: McpServer): string;
  lspPlugin(servers: LspServers): { path: string; content: string }[];
  transcriptDir(machine: Machine, cwd: string): string | undefined; // #929: undefined when transcripts are not kept per cwd (Codex); #161: on the machine's home
  // #929: cwd: Claude keys transcripts by it, Codex ignores it; sessionId pins the file to that session (Codex owns nothing without one)
  ownsTranscript(machine: Machine, path: string, cwd: string, sessionId: string | undefined): boolean;
  sessionFiles(machine: Machine, cwd: string, sessionId: string): Promise<string[]>; // #929: what deleting the session's transcripts removes
  readTurn(machine: Machine, path: string, since?: number): Promise<TranscriptTurn>;
  countMessages(machine: Machine, path: string): Promise<number>;
  planLimits(deps?: PlanLimitsDeps): Promise<RateLimits | undefined>;
  statusLimits(body: unknown, now: number): RateLimits | undefined;
}
