// The coding agents a stage can run (#516): each one's facts, which of them this machine has, and which one a stage runs.
// Page-safe facts only (#924): the page imports this file. Each agent's runner, which reads files and runs processes, is in agents/registry.ts.
import { AGENT_IDS, DEFAULT_AGENT, type AgentAvailability, type AgentId, type Config, type Exec, type Stage, type State } from './types.js';
import { probe } from './tools.js';

export interface AgentSpec {
  label: string; // how a run tab names it
  command: string; // the CLI on PATH, probed with --version, which a run's command line starts with and its shim is named after
  subcommands: readonly string[]; // the shim's first-arg passthrough (#696, #932): the CLI's own commands and any that open a session the user chose
  shimFlags: readonly string[]; // #932: sh case patterns that pass the shim through in any position: a session the user chose, or no conversation
  planLimits: boolean; // #925: the Hive reads this agent's plan limits (its runner's planLimits), so the footer's usage group offers their refresh
  canChooseSessionId: boolean; // #927: a run opens under an id the Hive chose; one that cannot (Codex) learns it from its first SessionStart, its free and local sessions too (#931)
  // #875: a copy's fork runs under the id the Hive chose (Claude's --fork-session --session-id). One that cannot (Codex, Copilot) opens under
  // a placeholder the fork's first SessionStart replaces; canChooseSessionId cannot say it, since Copilot chooses a new session's id, not a fork's
  forkKeepsHiveId: boolean;
  resumesAnyFolder: boolean; // #347: its resume finds a conversation of any folder (Codex's rollouts), so the register refuses a held one of another checkout; Claude reads only its cwd's transcripts
}

// A Record, so a new id in AGENT_IDS fails tsc until its entry exists; its runner joins agents/registry.ts the same way (#924).
export const AGENTS: Record<AgentId, AgentSpec> = {
  claude: {
    label: 'Claude', command: 'claude', planLimits: true, canChooseSessionId: true, forkKeepsHiveId: true, resumesAnyFolder: false,
    // as `claude --help` lists them, aliases included
    subcommands: [
      'agents', 'attach', 'auth', 'auto-mode', 'doctor', 'gateway', 'import', 'install', 'kill', 'logs', 'mcp', 'plugin', 'plugins', 'purge',
      'respawn', 'rm', 'setup-token', 'stop', 'ultrareview', 'update', 'upgrade',
    ],
    shimFlags: ['-p', '--print', '-h', '--help', '-v', '--version'], // #347: a resume (-r, -c, --session-id) registers; these run no conversation
  },
  codex: {
    label: 'Codex', command: 'codex', planLimits: true, canChooseSessionId: false, forkKeepsHiveId: false, resumesAnyFolder: true, // planLimits: #929, read from its rollouts
    // as `codex --help` lists them (finding §12), aliases included; fork opens a session the user chose, which the shim runs as typed (#932);
    // resume registers (#347)
    subcommands: [
      'agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin', 'app-server', 'remote-control', 'app', 'completion', 'update', 'doctor',
      'sandbox', 'debug', 'apply', 'a', 'queue', 'archive', 'delete', 'migrate-rollouts', 'unarchive', 'cloud', 'exec-server', 'features', 'help',
      'fork',
    ],
    shimFlags: ['-h', '--help', '-V', '--version'], // #932: no -c, which is a config override in Codex
  },
  copilot: {
    // #873: chooses its id (--session-id, spike §3); its sessions are not kept per cwd (spike §6); planLimits: #879, #962, GET /copilot_internal/user with the runs' token
    label: 'Copilot', command: 'copilot', planLimits: true, canChooseSessionId: true, forkKeepsHiveId: false, resumesAnyFolder: true,
    // as `copilot --help` lists them (spike §8): none opens a conversation, which only flags do
    subcommands: ['app', 'login', 'help', 'init', 'config', 'update', 'version', 'workflow', 'sessions', 'memories', 'plugin', 'mcp', 'skill', 'instruction', 'lsp', 'sandbox', 'completion'],
    shimFlags: ['-p', '--prompt', '--acp', '--connect', '--connect=*', '-h', '--help', '-v', '--version'], // a prompt-mode run, an ACP server, a remote session (#876), help and version: no conversation to capture
  },
};

/** Every agent, available: what the server assumes when no holder is handed (tests only: boot always detects). */
export const ALL_AGENTS: AgentAvailability[] = AGENT_IDS.map((agent) => ({ agent, available: true }));

/** Checks every agent's CLI, in parallel, on the machine (#161): the boot's is the daemon's own exec, the PATH a worker's pty resolves the
 * command with; found with its version line (#657). Typed by its exec alone: the page imports this file, and machine.ts is the server's. */
export async function detectAgents(machine: { exec: Exec }): Promise<AgentAvailability[]> {
  const probed = await Promise.all(AGENT_IDS.map((id) => probe(machine.exec, AGENTS[id].command)));
  return AGENT_IDS.map((agent, i) => ({ agent, ...probed[i] }));
}

export interface PathLookup { path: string; home: string; isExecutable(file: string): boolean }

// WSL appends the Windows PATH as /mnt/<letter>/…, where npm leaves an extensionless claude shim that would run Windows' node (#941)
const WINDOWS_DRIVE = /^\/mnt\/[a-zA-Z](\/|$)/;

/** A PATH entry on a Windows drive (#941). */
export const isWindowsDrive = (dir: string): boolean => WINDOWS_DRIVE.test(dir);

/** The folders a distro's command is looked for in, in order (#941, #1324): `path`'s, then <home>/.local/bin. A distro is POSIX, so `path`
 *  splits on :. A Windows drive's dir and a relative entry (empty, ., bin: the cwd's) are skipped. */
export const distroDirs = (path: string, home: string): string[] =>
  [...path.split(':').filter((dir) => dir.startsWith('/') && !isWindowsDrive(dir)), `${home}/.local/bin`];

/** The agents a distro has (#941): each command, under exactly its name, an executable file in one of distroDirs. No PATHEXT: claude.exe is
 *  never claude. Nothing runs: the caller passes isExecutable, since the page imports this file. */
export function agentsOnPath({ path, home, isExecutable }: PathLookup): AgentAvailability[] {
  const dirs = distroDirs(path, home);
  return AGENT_IDS.map((agent) => ({ agent, available: dirs.some((dir) => isExecutable(`${dir}/${AGENTS[agent].command}`)) }));
}

/** The agent a stage runs: its own, else the config's default. */
export const agentOf = (stage: Pick<Stage, 'agent'>, config: Pick<Config, 'defaultAgent'>): AgentId => stage.agent ?? config.defaultAgent;

/** What every run before #925 ran: a saved session or worker with no agent was Claude's. Frozen, not DEFAULT_AGENT, so a later default never
 * relabels old runs (config-migrate.ts freezes its own for the same reason). */
export const LEGACY_RUN_AGENT: AgentId = 'claude';

/** `value` when AGENT_IDS has it (#925): what an open route's kind and a saved run's agent are checked against. */
export const knownAgent = (value: unknown): AgentId | undefined => AGENT_IDS.find((id) => id === value);

/** The agents whose plan limits the Hive reads (#925), in AGENT_IDS order; `only` narrows them to the asked ones (#223: a chip's ↻). */
export const planLimitAgents = (only?: readonly AgentId[]): AgentId[] =>
  AGENT_IDS.filter((id) => AGENTS[id].planLimits && (only === undefined || only.includes(id)));

/** A saved run's agent (#925): its own when known, else LEGACY_RUN_AGENT. */
export const savedAgent = (value: unknown): AgentId => knownAgent(value) ?? LEGACY_RUN_AGENT;

/** What a worker or a live agent run runs (#925): its own agent. The reducer and the loader always set it; only a literal built without one
 * (a test's) reads as LEGACY_RUN_AGENT, the rule a saved run follows. */
export const ranAgent = (run: { agent?: AgentId }): AgentId => run.agent ?? LEGACY_RUN_AGENT;

/** The config's default agent as the live state holds it (#925); DEFAULT_AGENT on a state built without one. */
export const liveDefaultAgent = (state: Pick<State, 'defaultAgent'>): AgentId => state.defaultAgent ?? DEFAULT_AGENT;

/** The agent a stage runs, read in the reducer (#925): agentOf against the live state's default. */
export const stageAgentIn = (state: Pick<State, 'defaultAgent'>, stage: Pick<Stage, 'agent'>): AgentId =>
  agentOf(stage, { defaultAgent: liveDefaultAgent(state) });

/** The model a stage run passes (#290), resolved here only: the one picked by hand in the Start dialog; else the stage's own, when the run is
 * the stage's agent (a stage's model is a name of that agent, #516, #927); else the agent's default model (Config.agentModels, #482); else
 * none: the CLI's own default, no model flag. "padrão do {agente}" in the dialog means this chain. */
export const runModel = (picked: string | undefined, stage: Pick<Stage, 'model' | 'agent'>, agent: AgentId, config: Pick<Config, 'defaultAgent' | 'agentModels'>): string | undefined =>
  picked ?? stageModelFor(stage, agent, config.defaultAgent) ?? defaultModel(config, agent);

/** The stage's own model, when the run is the stage's agent (#290, #516, #927): a stage's model is a name of that agent. */
export const stageModelFor = (stage: Pick<Stage, 'model' | 'agent'>, agent: AgentId, defaultAgent: AgentId): string | undefined =>
  (agent === agentOf(stage, { defaultAgent }) ? stage.model : undefined);

/** The Hive's default model for `agent` (#482): what every run that names none passes; undefined = the CLI's own, no model flag. The one read. */
export const defaultModel = (config: Pick<Config, 'agentModels'>, agent: AgentId): string | undefined => config.agentModels[agent] ?? undefined;

/** A headless run's input with its agent's default model when it names none (#482): the template reviewer, assist, the benchmark's evaluation. */
export function withDefaultModel<T extends { agent: AgentId; model?: string }>(input: T, config: Pick<Config, 'agentModels'>): T {
  const model = input.model ?? defaultModel(config, input.agent);
  return model === undefined ? input : { ...input, model };
}

/** Why a run of a disabled agent cannot start (#482), or undefined. */
export const disabledRefusal = (agent: AgentId, enabled: Record<AgentId, boolean>): string | undefined =>
  (enabled[agent] ? undefined : `agent ${agent} is disabled: enable it in Settings › execution › agents`);

/** An agent as the UI and a review mention name it (#536, #925): its own label, lowercase as every label is. The one agent-to-label map. */
export const agentName = (agent: AgentId): string => AGENTS[agent].label.toLowerCase();

/** Whether boot found `agent` on PATH (#516); one it never checked is not. The menus that open a session disable the others (#931). */
export const isAvailable = (agent: AgentId, agents: readonly AgentAvailability[]): boolean => agents.some((a) => a.agent === agent && a.available);

/** Why a run of an agent boot did not find cannot start here (#516): what a refusal on the local machine still says (#946), since a restart
 *  is still its fix there. */
export const notOnPathRefusal = (agent: AgentId): string => `agent ${agent} is not on PATH: install it, then restart the Hive`;

/** Why a run of `agent` cannot start, or undefined: one boot did not find (or never checked), then one the config disables (#482); both refused
 * before any worktree. */
export function agentRefusal(agent: AgentId, agents: readonly AgentAvailability[], enabled: Record<AgentId, boolean>): string | undefined {
  return isAvailable(agent, agents) ? disabledRefusal(agent, enabled) : notOnPathRefusal(agent);
}
