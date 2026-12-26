// Whether a machine is a stopped distro (#1320), read from wsl.exe's listings alone: a call on the distro would wake it.
import { type MachineId, WSL_MACHINE_PREFIX } from '../types.js';
import type { NodeStore } from './hive-node.js';
import { listDistros, type WslDeps } from './wsl-exe.js';

export const STOPPED = 'stopped'; // #946, decision 1: a distro wsl.exe does not list as running

export type IsStopped = (machine: MachineId) => Promise<boolean>;

/** Installed and not running, the rule GET /machines lists by. One that is not installed is not stopped: its own failure names it. Never
 *  rejects: listDistros answers [] for a wsl.exe that is missing or fails. */
export const createIsStopped = ({ platform, wsl }: { platform: NodeJS.Platform; wsl: WslDeps }): IsStopped => async (machine) => {
  if (platform !== 'win32' || !machine.startsWith(WSL_MACHINE_PREFIX)) return false;
  const distro = machine.slice(WSL_MACHINE_PREFIX.length);
  const [installed, running] = await Promise.all([listDistros(wsl), listDistros(wsl, { running: true })]);
  return installed.includes(distro) && !running.includes(distro);
};

/** False for a distro the store holds something of (#1314): a start during its Node's download waits, and one after a failure tries again,
 *  in place of being refused as stopped. */
export const unlessHeld = (isStopped: IsStopped, stateOf: NodeStore['stateOf']): IsStopped => async (machine) =>
  stateOf(machine) === undefined && isStopped(machine);
