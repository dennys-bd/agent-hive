import { isAbsolute, posix } from 'node:path';
import { LOCAL_MACHINE, type MachineId, WSL_MACHINE_PREFIX } from './types.js';
import { isDistro } from './workspace-place.js';

// A workspace's machine (#931), out of config.ts, which is past 400 lines. Required, no migration: one message for missing and malformed.
const FILE = 'hive.config.json';

export { isDistro }; // workspace-place.ts' since #1326: the page needs it, and this file imports node:path

export function parseWorkspaceMachine(raw: unknown, field: string): MachineId {
  if (raw === LOCAL_MACHINE) return raw;
  if (typeof raw === 'string' && raw.startsWith(WSL_MACHINE_PREFIX) && isDistro(raw.slice(WSL_MACHINE_PREFIX.length))) return raw;
  throw new Error(`${FILE}: "${field}.machine" must be "local" or "wsl:<distro>"`);
}

// A distro's disk is Linux, whatever the host: its path is POSIX. A local workspace keeps the host's rule. This is the stored form: on win32
// a save's folder has been through workspace-place.ts' rule first (#1326), and the boot, which shares this parser, has no WSL facts to run it with.
export function requireWorkspacePath(raw: unknown, machine: MachineId, field: string): string {
  const absolute = machine.startsWith(WSL_MACHINE_PREFIX) ? posix.isAbsolute : isAbsolute;
  if (typeof raw !== 'string' || !absolute(raw)) throw new Error(`${FILE}: "${field}.path" must be an absolute path`);
  return raw;
}

/** A ?machine= query (#932): 'local' or 'wsl:<distro>', the rule a workspace's machine follows; undefined for anything else. */
export function machineQuery(raw: unknown): MachineId | undefined {
  try {
    return parseWorkspaceMachine(raw, 'machine');
  } catch {
    return undefined;
  }
}
