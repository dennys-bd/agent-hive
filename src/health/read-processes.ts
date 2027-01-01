import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { cpus } from 'node:os';
import { promisify } from 'node:util';
import { findPosixShell } from '../posix-shell.js';
import { hiveRam, ptyOf } from './attribution.js';
import { readDarwinProcesses, readLinuxProcesses } from './processes-posix.js';
import { readWin32Processes, residentTable, startTablePowerShell, TAGS_SCRIPT } from './processes-win32.js';
import type { ProcessIo, ProcessRow, ProcessTable, PtyRef, RawProcess } from './types.js';

const execFileAsync = promisify(execFile);
const TAGS_TIMEOUT_MS = 5000;
const TAGS_MAX_BUFFER = 8 * 1024 * 1024;
type Reader = (io: ProcessIo, ids: ReadonlySet<string>) => Promise<RawProcess[]>;
const READERS: Partial<Record<NodeJS.Platform, Reader>> = { darwin: readDarwinProcesses, linux: readLinuxProcesses, win32: readWin32Processes };

async function msysTags(): Promise<string> {
  const found = findPosixShell();
  if (found === undefined) throw new Error('no Git for Windows');
  const { stdout } = await execFileAsync(found.shell, ['-c', TAGS_SCRIPT], { windowsHide: true, timeout: TAGS_TIMEOUT_MS, maxBuffer: TAGS_MAX_BUFFER });
  return stdout;
}

// The process ended meanwhile, or is another user's
function orGone(read: () => string): string | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The real reads, for the worker thread alone (#978): a child and a walk of /proc would hold the main loop. */
export const processIo = (tableIdleMs: number): ProcessIo => ({
  exec: (file, args, opts) => execFileAsync(file, args, opts),
  listProc: () => readdirSync('/proc').filter((name) => /^\d+$/.test(name)),
  readProc: (path) => orGone(() => readFileSync(path, 'utf8')),
  readLink: (path) => orGone(() => readlinkSync(path)),
  winTable: residentTable(() => startTablePowerShell(tableIdleMs)),
  msysTags,
  cores: () => cpus().length,
  now: Date.now,
});

// Named field by field, so nothing a reader adds to a raw row crosses by accident
function rowOf({ pid, ppid, startKey, startedAt, name, script, cpuMs, ram }: RawProcess, ptyId: string): ProcessRow {
  return { pid, ppid, startKey, startedAt, name, ...(script === undefined ? {} : { script }), cpuMs, ram, ptyId };
}

/** One table of the processes of `ptys` on `platform`. Never rejects, and never says why it failed: an execFile error carries the output, which
 *  here is every environment. */
export async function readProcesses(platform: NodeJS.Platform, io: ProcessIo, ptys: readonly PtyRef[], daemonPid: number): Promise<ProcessTable | undefined> {
  try {
    const raw = (await READERS[platform]?.(io, new Set(ptys.map(({ id }) => id)))) ?? [];
    if (raw.length === 0) return undefined; // a machine always runs something
    const owned = ptyOf(raw, ptys);
    const rows = raw.flatMap((row): ProcessRow[] => {
      const ptyId = owned.get(row.pid);
      return ptyId === undefined ? [] : [rowOf(row, ptyId)];
    });
    return { at: io.now(), cores: io.cores(), ram: hiveRam(raw, owned, daemonPid), rows };
  } catch {
    return undefined;
  }
}
