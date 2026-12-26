// What step 1 of the tour says of a machine (#1343) beyond the rules it shares with Settings (machine-facts.ts): each row's name, its version
// and the one lack its guidance names. Pure.
import { agentName } from '../../../agents';
import type { MachineLack, MachineStatus } from '../../../types';
import { isAgent, type ToolId } from '@/lib/machine-facts';

export const nameOf = (id: ToolId): string => (isAgent(id) ? agentName(id) : id);

/** The number in what a CLI prints for --version, whose first line would not fit a column. */
export const versionOf = (version: string): string => /\d+(?:\.\d+){1,2}/.exec(version)?.[0] ?? version;

/** What to install first there. The server lists the lacks by need, but an optional agent may come before a blocking one. */
export function shownLack({ lacks }: MachineStatus): MachineLack | undefined {
  const installs = lacks.filter((lack) => lack.kind === 'install');
  return installs.find((lack) => lack.level === 'blocking') ?? installs[0];
}
