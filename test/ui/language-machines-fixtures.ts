import type { LanguageMachines } from '../../src/ui/components/settings/language-machines';
import type { MachineRead, Servers } from '../../src/ui/lib/settings-languages';
import { type InstallState, type MachineId, SERVER_IDS } from '../../src/types';

/** Every server absent but the given ones, and a machine that was read with them (#1350). */
export const serversOf = (patch: Partial<Servers> = {}): Servers => ({ ...Object.fromEntries(SERVER_IDS.map((id): [string, InstallState] => [id, { state: 'absent' }])), ...patch }) as Servers;
export const readMachine = (id: MachineId, patch: Partial<Servers> = {}): MachineRead => ({ id, read: 'read', servers: serversOf(patch) });

/** What the detail and the checkers are given: these machines, with nothing running. */
export const machinesOf = (machines: readonly MachineRead[], rest: Partial<LanguageMachines> = {}): LanguageMachines =>
  ({ installs: { machines }, checking: new Set(), workspaces: [], needsGit: false, act: () => undefined, ...rest });
