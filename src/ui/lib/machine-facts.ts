// What one GET /machines answer says to the tour's first step (#1343) and to Settings' agents and accounts cards (#1341): which machines
// count, where an agent is and which login each machine has. Pure and with no copy: the screens word it.
import { isAvailable } from '../../agents.js';
import {
  AGENT_IDS, type AgentAvailability, type AgentId, type HostFacts, LOCAL_MACHINE, type MachineId, type MachineStatus, type MachineToolName, WSL_MACHINE_PREFIX,
} from '../../types.js';

export type ToolId = AgentId | MachineToolName;
export interface Found { available: boolean; version?: string }
/** What a screen holds of the machines, as useMachines answers it: undefined and {} before the first answer. */
export interface MachinesHeld { machines: readonly MachineStatus[] | undefined; host: HostFacts }

export const isAgent = (id: ToolId): id is AgentId => AGENT_IDS.some((agent) => agent === id);

/** What was read of `id` on the machine; undefined when it was not, which never means missing. */
export const foundOn = ({ agents, tools }: MachineStatus, id: ToolId): Found | undefined =>
  (isAgent(id) ? agents?.find((row) => row.agent === id) : tools?.find((row) => row.tool === id));

/** The default distro while no workspace uses any machine: the one a check has to name for it to be read. */
export function unusedDefault(machines: readonly MachineStatus[], { defaultDistro }: HostFacts): MachineId | undefined {
  if (defaultDistro === undefined || machines.some((machine) => machine.used)) return undefined;
  return `${WSL_MACHINE_PREFIX}${defaultDistro}`;
}

/** The machines workspaces use; before the first one, Windows and the default distro. */
export function columnsOf(machines: readonly MachineStatus[], host: HostFacts): readonly MachineStatus[] {
  const used = machines.filter((machine) => machine.used);
  if (used.length > 0) return used;
  const distro = unusedDefault(machines, host);
  return machines.filter(({ id }) => id === LOCAL_MACHINE || id === distro);
}

const LOCAL_UNREAD: MachineStatus = { id: LOCAL_MACHINE, status: 'ready', used: false, lacks: [] };
const unreadDistro = (id: MachineId): MachineStatus => ({ id, status: 'not_checked', used: true, lacks: [] });

/** The machines an agent is looked for on. known: what boot found here. With no answer, or a failed one, each distro a saved workspace names
 *  counts as not read, so an agent that is only there never flashes as missing. */
export function countedMachines({ machines, host }: MachinesHeld, known: readonly AgentAvailability[], workspaceMachines: readonly MachineId[]): readonly MachineStatus[] {
  const held = machines?.find(({ id }) => id === LOCAL_MACHINE);
  const local: MachineStatus = { ...(held ?? LOCAL_UNREAD), agents: held?.agents ?? [...known] };
  if (machines !== undefined && host.wsl === true) return columnsOf(machines, host).map((machine) => (machine.id === LOCAL_MACHINE ? local : machine));
  // a failed read is held as a local machine with no facts and no agents, which no real answer is
  if (host.wsl === false || held?.agents !== undefined) return [local];
  return [local, ...[...new Set(workspaceMachines)].filter((id) => id !== LOCAL_MACHINE).map(unreadDistro)];
}

/** What the counted machines say of an agent. The three lists hold each counted machine once. */
export interface AgentPlaces {
  state: 'installed' | 'missing' | 'unread';
  on: readonly MachineId[];
  missingOn: readonly MachineId[];
  unread: readonly { id: MachineId; isStopped: boolean }[];
}

/** A machine was read when it lists its agents, whatever its status: a distro without Node 24 still does. */
export function agentPlaces(agent: AgentId, counted: readonly MachineStatus[]): AgentPlaces {
  const idsWhere = (isFound: boolean): MachineId[] =>
    counted.filter(({ agents }) => agents !== undefined && isAvailable(agent, agents) === isFound).map(({ id }) => id);
  const on = idsWhere(true);
  const unread = counted.filter(({ agents }) => agents === undefined).map(({ id, status }) => ({ id, isStopped: status === 'stopped' }));
  return { state: on.length > 0 ? 'installed' : unread.length > 0 ? 'unread' : 'missing', on, missingOn: idsWhere(false), unread };
}

export type LoginState =
  | { state: 'loggedIn'; account?: string }
  | { state: 'loggedOut' } | { state: 'noCli' } | { state: 'stopped' } | { state: 'notChecked' };

/** A CLI's login on a machine. What was not read never reads as logged out. */
export function loginOn(machine: MachineStatus, cli: 'claude' | 'gh'): LoginState {
  if (machine.status === 'stopped') return { state: 'stopped' };
  const found = machine.status === 'ready' ? foundOn(machine, cli) : undefined;
  if (found === undefined) return { state: 'notChecked' };
  if (!found.available) return { state: 'noCli' };
  const login = machine.logins?.[cli];
  if (login === undefined) return { state: 'notChecked' };
  if (!login.loggedIn) return { state: 'loggedOut' };
  return login.account === undefined ? { state: 'loggedIn' } : { state: 'loggedIn', account: login.account };
}
