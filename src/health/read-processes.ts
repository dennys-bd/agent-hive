import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findPosixShell } from '../posix-shell.js';
import { tableOf } from './attribution.js';
import { procIo } from './proc-io.js';
import { readDarwinProcesses, readLinuxProcesses } from './processes-posix.js';
import { readWin32Processes, residentTable, startTablePowerShell, TAGS_SCRIPT } from './processes-win32.js';
import type { ProcessIo, Asked, ProcessTable, RawProcess } from './types.js';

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

/** The real reads, for the worker thread alone (#978): a child and a walk of /proc would hold the main loop. */
export const processIo = (tableIdleMs: number): ProcessIo => ({
  ...procIo,
  exec: (file, args, opts) => execFileAsync(file, args, { ...opts, windowsHide: true }), // #980: netstat.exe would open a console window
  winTable: residentTable(() => startTablePowerShell(tableIdleMs)),
  msysTags,
});

/** One table of the processes of `asked` on `platform`. Never rejects, and never says why it failed: an execFile error carries the output, which
 *  here is every environment. */
export async function readProcesses(platform: NodeJS.Platform, io: ProcessIo, asked: Asked, daemonPid: number): Promise<ProcessTable | undefined> {
  try {
    const raw = (await READERS[platform]?.(io, new Set([...asked.ptys, ...asked.ended].map(({ id }) => id)))) ?? [];
    return raw.length === 0 ? undefined : tableOf(raw, asked, { daemonPid, at: io.now(), cores: io.cores(), platform }); // a machine always runs something
  } catch {
    return undefined;
  }
}
