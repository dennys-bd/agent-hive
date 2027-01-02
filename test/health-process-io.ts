import type { HealthRecords } from '../src/health/pty-records.js';
import type { Orphans, ProcessIo } from '../src/health/types.js';

const missing = (what: string): Promise<never> => Promise.reject(new Error(`ENOENT: ${what}`));
export const PROCESS_NOW = 1_800_000_000_000;

/** A machine with no process to list (#978): a test gives the parts its reader reads. */
export const fakeProcessIo = (over: Partial<ProcessIo> = {}): ProcessIo => ({
  exec: (file) => missing(file), listProc: () => [], readProc: () => undefined, readLink: () => undefined, listFds: () => [],
  winTable: () => missing('powershell.exe'), msysTags: () => missing('sh.exe'),
  cores: () => 4, now: () => PROCESS_NOW,
  ...over,
});

/** Records that know no pty (#981). */
export const noRecords = (over: Partial<HealthRecords> = {}): HealthRecords => ({ booted: () => undefined, ended: () => [], prune: () => undefined, isDue: () => false, ...over });
export const NO_ORPHANS: Orphans = { processes: [], isPartial: false };
