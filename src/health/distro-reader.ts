// What a WSL distro's helper reads of its own distro (#979). It runs in the distro, so nothing here may bring the daemon's code into its bundle.
import type { AskedPtys } from '../machine.js';
import { tableOf } from './attribution.js';
import { endIo } from './end-io.js';
import { type EndIo, endProcess } from './end-process.js';
import { parseMeminfo, parsePsi } from './machine-linux.js';
import type { Ports } from './ports.js';
import { readLinuxProcesses } from './processes-posix.js';
import { type DistroReading, END_TIMEOUT_MS, type EndOutcome, type EndTarget, type ProcessTable, type ProcIo } from './types.js';

const MEMINFO = '/proc/meminfo';
const PSI = '/proc/pressure/memory';
const BOOT_ID = '/proc/sys/kernel/random/boot_id';

const bootIdIn = (io: ProcIo): string | undefined => io.readProc(BOOT_ID)?.trim() || undefined;

// Without the boot id a pid and its start could be another boot's, so there is no table without it
async function tableIn(io: ProcIo, { ptyIds, endedIds }: AskedPtys, helperPid: number): Promise<ProcessTable | undefined> {
  const bootId = bootIdIn(io);
  if (bootId === undefined) return undefined;
  try {
    const raw = await readLinuxProcesses(io, new Set([...ptyIds, ...endedIds]));
    const asked = { ptys: ptyIds.map((id) => ({ id })), ended: endedIds.map((id) => ({ id })) };
    return { ...tableOf(raw, asked, { daemonPid: helperPid, at: io.now(), cores: io.cores(), platform: 'linux' }), bootId };
  } catch {
    return undefined;
  }
}

/** The distro's memory, its PSI figure, its boot id and, with ids, the processes of those ptys; each fails alone. The helper stands for the daemon,
 *  so the total holds the ptys and everything the helper started. ports: the helper's own (#980), kept from one call to the next. */
export async function readDistro(io: ProcIo, asked: AskedPtys | undefined, helperPid: number, ports: Ports): Promise<DistroReading> {
  const { memory } = parseMeminfo(io.readProc(MEMINFO) ?? '', true);
  const stalled = parsePsi(io.readProc(PSI) ?? '');
  const bootId = bootIdIn(io);
  const table = asked === undefined ? undefined : await tableIn(io, asked, helperPid);
  return {
    ...(memory === undefined ? {} : { memory }), ...(stalled === undefined ? {} : { stalled }), ...(bootId === undefined ? {} : { bootId }),
    ...(table === undefined ? {} : { table: await ports.addTo(table) }),
  };
}

/** The end of a process in the helper's own distro (#981). signal: aborted when the daemon gave up, or its link closed; the limit counts on this
 *  side too, since a cancel may be late. end: a test's. */
export function endInDistro(
  io: ProcIo, target: EndTarget, asked: AskedPtys, { helperPid, signal, end = endIo }: { helperPid: number; signal: AbortSignal; end?: EndIo },
): Promise<EndOutcome> {
  const deadline = Date.now() + END_TIMEOUT_MS;
  const isOver = (): boolean => signal.aborted || Date.now() >= deadline;
  return endProcess({ ...end, platform: 'linux', read: () => tableIn(io, asked, helperPid), isOver }, target);
}
