// What the languages card hands its list, its detail and its checkers about the machines in use (#1350).
import type { SavedWorkspace } from '@/components/settings/machine-rows';
import type { PageInstalls } from '@/lib/settings-languages';
import type { InstallAction, InstallTarget, MachineId } from '../../../types.js';

export interface LanguageMachines {
  installs: PageInstalls; // in the machines card's order
  checking: ReadonlySet<string>; // the lines being rechecked, by lineKey
  workspaces: readonly SavedWorkspace[];
  needsGit: boolean; // Windows has no Git for Windows, so nothing installs there
  act(target: InstallTarget, action: InstallAction, machine: MachineId): void;
}

/** The one machine in use, whose servers are drawn as before there were several; undefined when there are more. */
export const onlyMachine = ({ installs }: Pick<LanguageMachines, 'installs'>): MachineId | undefined => (installs.machines.length === 1 ? installs.machines[0].id : undefined);

/** The refusals that mean a distro has no Node 24 (#1350): its lines and its banner word them alike. */
export const NO_NODE: readonly string[] = ['node_missing', 'node_old'];
