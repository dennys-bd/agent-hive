// The state stream's machineInstall (#1337) and machines (#1338) events: useHiveState's one EventSource hears them; useMachines listens here.
import type { MachineInstallEvent, MachinesEvent } from '../../types.js';

const installListeners = new Set<(event: MachineInstallEvent) => void>();
const machinesListeners = new Set<(event: MachinesEvent) => void>();

export const onMachineInstall = (listener: (event: MachineInstallEvent) => void): (() => void) => {
  installListeners.add(listener);
  return () => { installListeners.delete(listener); };
};
export const emitMachineInstall = (event: MachineInstallEvent): void => {
  for (const listener of installListeners) listener(event);
};

export const onMachines = (listener: (event: MachinesEvent) => void): (() => void) => {
  machinesListeners.add(listener);
  return () => { machinesListeners.delete(listener); };
};
export const emitMachines = (event: MachinesEvent): void => {
  for (const listener of machinesListeners) listener(event);
};
