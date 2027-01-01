// What a WSL distro's helper reads of its own distro (#979). It runs in the distro, so nothing here may bring the daemon's code into its bundle.
import { tableOf } from './attribution.js';
import { parseMeminfo, parsePsi } from './machine-linux.js';
import type { Ports } from './ports.js';
import { readLinuxProcesses } from './processes-posix.js';
import type { DistroReading, ProcessTable, ProcIo } from './types.js';

const MEMINFO = '/proc/meminfo';
const PSI = '/proc/pressure/memory';
const BOOT_ID = '/proc/sys/kernel/random/boot_id';

// Without the boot id a pid and its start could be another boot's, so there is no table without it
async function tableIn(io: ProcIo, ptyIds: readonly string[], helperPid: number, ports: Ports): Promise<ProcessTable | undefined> {
  const bootId = io.readProc(BOOT_ID)?.trim();
  if (bootId === undefined || bootId === '') return undefined;
  try {
    const raw = await readLinuxProcesses(io, new Set(ptyIds));
    return await ports.addTo({ ...tableOf(raw, ptyIds.map((id) => ({ id })), helperPid, io.now(), io.cores()), bootId });
  } catch {
    return undefined;
  }
}

/** The distro's memory, its PSI figure and, with ids, the processes of those ptys; each fails alone. The helper stands for the daemon, so the
 *  total holds the ptys and everything the helper started. ports: the helper's own (#980), kept from one call to the next. */
export async function readDistro(io: ProcIo, ptyIds: readonly string[] | undefined, helperPid: number, ports: Ports): Promise<DistroReading> {
  const { memory } = parseMeminfo(io.readProc(MEMINFO) ?? '', true);
  const stalled = parsePsi(io.readProc(PSI) ?? '');
  const table = ptyIds === undefined ? undefined : await tableIn(io, ptyIds, helperPid, ports);
  return { ...(memory === undefined ? {} : { memory }), ...(stalled === undefined ? {} : { stalled }), ...(table === undefined ? {} : { table }) };
}
