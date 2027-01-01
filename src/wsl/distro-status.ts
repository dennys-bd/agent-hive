// What a machine can run (#946, node 5.4 of #942): its agents, its tools and logins (#1324), the status GET /machines lists, and the
// refusal of a run whose agent its machine cannot start. One place, so the page's list and every start and spawn read the same agents.
import { isAvailable, notOnPathRefusal } from '../agents.js';
import { machineCodexHome } from '../agents/codex-home.js';
import { createDistroGhToken, type GhToken } from '../github-token.js';
import type { Machine } from '../machine.js';
import { placeRefusal } from '../machine-refusals.js';
import { machineRefusal } from '../machines.js';
import { isRecord } from '../remote/frames.js';
import {
  type AgentAvailability, type AgentId, type Config, type Language, type MachineId, type MachineLogin, type MachineStatus, type MachineTool, WSL_MACHINE_PREFIX,
} from '../types.js';
import type { DistroTools } from './distro-tools.js';
import { tIn } from '../ui/i18n.js';
import { HELPER_FAILED } from './helper-install.js';

export const AUTH_TIMEOUT_MS = 15_000; // decision 3: a login check that hangs reads as logged out instead of holding the start
export const READY = 'ready';
export const NOT_CHECKED = 'not_checked'; // #1324: a running distro no workspace uses, read only when asked
export const AGENT_UNAVAILABLE = 'agent_unavailable';
export const AGENT_LOGGED_OUT = 'agent_logged_out';
const ROOT = '/'; // a distro's disk always has it: the stat only waits for the helper (decision 6)

/** A distro's machine as the registry builds it (#945): the last hello's WSL version, the version of the Hive's Node it runs on (#1314), and
 *  what it has now (#1324) and whether its helper's link is open (#982). Any other machine has none of them. */
export type VersionedMachine = Machine & {
  wslVersion?(): 1 | 2 | null; hiveNode?(): string | undefined; readTools?(): Promise<DistroTools | undefined>; isConnected?(): boolean;
};
/** A chosen account skips its own agent's login check only: Claude's says nothing of Codex's (#1331), nor of the gh login Copilot runs on (#1332). */
export interface AgentCheck { language: Language; skipClaudeLogin: boolean; skipCopilotLogin: boolean }
export interface AgentRefusal { message: string; code: typeof AGENT_UNAVAILABLE | typeof AGENT_LOGGED_OUT; agent: AgentId; machine: MachineId }
/** Where a spawn runs (decisions 6 and 8): its machine, the workspace's folder there, whose stat waits for a distro's helper, and the workspace's name. */
export type RunPlace = AgentCheck & { machine: Machine; folder: string; workspace: string };

const onDistro = (machine: Pick<Machine, 'id'>): boolean => machine.id.startsWith(WSL_MACHINE_PREFIX);

/** What the agent check reads of the config (decision 2): a selected account carries its token in the run's env, so no login check of its agent. */
export const agentCheck = (config: Pick<Config, 'accounts'>, language: Language): AgentCheck =>
  ({ language, skipClaudeLogin: config.accounts.claude !== undefined, skipCopilotLogin: config.accounts.copilot !== undefined });

/** Whether the machine's claude is logged in (decision 3), read on every call: exit 0 with loggedIn true; anything else is logged out. */
export async function loginOf(machine: Pick<Machine, 'exec'>): Promise<boolean> {
  try {
    const { stdout } = await machine.exec('claude', ['auth', 'status'], { timeout: AUTH_TIMEOUT_MS });
    const status: unknown = JSON.parse(stdout);
    return isRecord(status) && status.loggedIn === true;
  } catch {
    return false; // exit 1, output that is not its JSON, a timeout
  }
}

const CODEX_CONFIG_MAX = 1 << 20;
const OPENAI = 'openai'; // Codex's own provider, the one its login is for
// A line of config.toml that sets the provider, in a profile's table too. Matched, not parsed as TOML: a wrong match only lets a start through
// to Codex's own login screen
const PROVIDER_LINE = /^[ \t]*model_provider[ \t]*=[ \t]*(?:"([^"\n]+)"|'([^'\n]+)')/gm;

// Codex answers "Not logged in" for a model provider of the user's own, which has no OpenAI login to make (#1331). The file is only read
async function hasOwnProvider({ info, fs, paths }: Pick<Machine, 'info' | 'fs' | 'paths'>): Promise<boolean> {
  const path = paths.join(machineCodexHome(info(), paths), 'config.toml');
  const text = await fs.readFile(path, { maxBytes: CODEX_CONFIG_MAX, encoding: 'utf8' }).catch(() => ''); // missing or unreadable: no provider
  return [...text.matchAll(PROVIDER_LINE)].some((line) => (line[1] ?? line[2]) !== OPENAI);
}

/** Whether the machine's codex can start without its login screen (#1331), read on every call: `codex login status` exits 0, or its
 *  config.toml names a provider other than OpenAI. A timeout counts as a failed status. */
export async function codexLoginOf(machine: Pick<Machine, 'exec' | 'info' | 'fs' | 'paths'>): Promise<boolean> {
  try {
    await machine.exec('codex', ['login', 'status'], { timeout: AUTH_TIMEOUT_MS });
    return true;
  } catch {
    return hasOwnProvider(machine);
  }
}

type LoginMachine = Pick<Machine, 'id' | 'info' | 'exec' | 'fs' | 'paths'>;
// Copilot runs on the machine's gh login when no account is chosen (#1332). A holder of its own, read on every call as the others are: the
// server's keeps a token for a minute, and a logout must be seen at once
const hasGhLogin = (machine: Pick<Machine, 'exec'>): Promise<boolean> => createDistroGhToken({ exec: machine.exec }).token().then(() => true, () => false);

async function isLoggedIn(agent: AgentId, machine: LoginMachine, { skipClaudeLogin, skipCopilotLogin }: AgentCheck): Promise<boolean> {
  if (agent === 'claude') return skipClaudeLogin || loginOf(machine);
  return agent === 'codex' ? codexLoginOf(machine) : skipCopilotLogin || hasGhLogin(machine);
}

/** What a status reads of the accounts (#1324): a chosen one skips its own check, since every call then answers for it. gh: the machine's holder. */
export interface LoginChecks { skipClaude: boolean; skipGh: boolean; gh: Pick<GhToken, 'token' | 'login'> }
/** What one machine answers of itself; the route adds whether it is used and what it lacks. */
export type MachineReading = Omit<MachineStatus, 'used' | 'lacks'>;

// The token says whether it is logged in; the name takes a request on a distro, so none read is not a logout
async function ghLoginOf(gh: LoginChecks['gh']): Promise<MachineLogin> {
  if (!(await gh.token().then(() => true, () => false))) return { loggedIn: false };
  const account = await gh.login().catch(() => '');
  return account === '' ? { loggedIn: true } : { loggedIn: true, account };
}

async function loginsOf(machine: Pick<Machine, 'exec'>, has: { agents: readonly AgentAvailability[]; tools?: readonly MachineTool[] }, checks: LoginChecks): Promise<NonNullable<MachineStatus['logins']>> {
  const hasGh = has.tools?.some((t) => t.tool === 'gh' && t.available) ?? false;
  const [claude, gh] = await Promise.all([
    !checks.skipClaude && isAvailable('claude', has.agents) ? loginOf(machine).then((loggedIn): MachineLogin => ({ loggedIn })) : undefined,
    !checks.skipGh && hasGh ? ghLoginOf(checks.gh) : undefined,
  ]);
  return { ...(claude && { claude }), ...(gh && { gh }) };
}

/** The local machine as GET /machines lists it: always ready, with the detected holder's lists. Its logins only show: no start reads them (decision 2). */
export async function localStatus(machine: Pick<Machine, 'id' | 'info' | 'exec'>, tools: MachineTool[], checks: LoginChecks): Promise<MachineReading> {
  const { agents } = machine.info();
  return { id: machine.id, status: READY, tools, agents, logins: await loginsOf(machine, { agents, tools }, checks) };
}

/** A running distro as GET /machines lists it (decisions 1 and 11): the stat starts its helper when it has none, and one that cannot start
 *  still lists what the read found (#1324). The read comes after the stat: the hello of a helper that started later would drop it. The
 *  caller lists a stopped or an unused distro itself, never asking its machine. */
export async function distroStatus(machine: VersionedMachine, checks: LoginChecks): Promise<MachineReading> {
  const refused = await machineRefusal(machine, ROOT);
  const read = await machine.readTools?.();
  const found = read === undefined ? {} : { tools: read.tools, agents: read.agents };
  const wslVersion = machine.wslVersion?.() ?? null;
  if (refused !== undefined) return { id: machine.id, status: refused.reason ?? HELPER_FAILED, wslVersion, ...found };
  const has = { agents: machine.info().agents, ...found };
  const hiveNode = machine.hiveNode?.();
  return { id: machine.id, status: READY, wslVersion, ...(hiveNode === undefined ? {} : { hiveNode }), ...has, logins: await loginsOf(machine, has, checks) };
}

/** Why `agent` cannot run on `machine` (decisions 7 to 9), or undefined. Called after a call that waited for a distro's helper (decision 6),
 *  so info() answers. Local keeps agentRefusal's words and has no login check. On a distro the login asked is the agent's own (#1331), and for Copilot gh's (#1332). */
export async function agentOnMachine(agent: AgentId, machine: LoginMachine, check: AgentCheck): Promise<AgentRefusal | undefined> {
  const { language } = check;
  const named = { agent, machine: machine.id };
  if (!isAvailable(agent, machine.info().agents)) {
    return { message: onDistro(machine) ? tIn(language, 'machine.agentUnavailable', named) : notOnPathRefusal(agent), code: AGENT_UNAVAILABLE, ...named };
  }
  if (!onDistro(machine) || (await isLoggedIn(agent, machine, check))) return undefined;
  const key = agent === 'copilot' ? 'machine.copilotNoGhLogin' : 'machine.agentLoggedOut'; // "run copilot and log in" would not help: the login is gh's
  return { message: tIn(language, key, named), code: AGENT_LOGGED_OUT, ...named };
}

/** A spawn's check (decisions 6 and 8): what the machine lacks and the stat of the workspace's folder, which waits for a distro's helper (#1320), then
 *  the agent on the machine. The refusal's words, or undefined. A folder that is only missing refuses nothing here, as machineRefusal says. */
export async function runRefusal(agent: AgentId, { machine, folder, workspace, ...check }: RunPlace): Promise<string | undefined> {
  const refused = await placeRefusal({ machine, folder, workspace, language: check.language });
  return refused?.message ?? (await agentOnMachine(agent, machine, check))?.message;
}
