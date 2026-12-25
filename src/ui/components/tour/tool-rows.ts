// What step 1 of the tour says of a machine (#1343), from one GET /machines answer: which machines are columns, what was found on each, and
// the one lack its guidance names. Pure.
import { agentName } from '../../../agents';
import { AGENT_IDS, type AgentId, type HostFacts, LOCAL_MACHINE, type MachineId, type MachineLack, type MachineStatus, type MachineToolName, WSL_MACHINE_PREFIX } from '../../../types';

export type ToolId = AgentId | MachineToolName;
export interface Found { available: boolean; version?: string }

const isAgent = (id: ToolId): id is AgentId => AGENT_IDS.some((agent) => agent === id);

export const nameOf = (id: ToolId): string => (isAgent(id) ? agentName(id) : id);

/** The number in what a CLI prints for --version, whose first line would not fit a column. */
export const versionOf = (version: string): string => /\d+(?:\.\d+){1,2}/.exec(version)?.[0] ?? version;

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

/** What to install first there. The server lists the lacks by need, but an optional agent may come before a blocking one. */
export function shownLack({ lacks }: MachineStatus): MachineLack | undefined {
  const installs = lacks.filter((lack) => lack.kind === 'install');
  return installs.find((lack) => lack.level === 'blocking') ?? installs[0];
}
