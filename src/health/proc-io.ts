// The reads of /proc (#978), in a file of their own: a WSL distro's helper loads it (#979), and must bundle no PowerShell and no Git code.
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { cpus } from 'node:os';
import type { ProcIo } from './types.js';

// The process ended meanwhile, or is another user's
function orGone<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** Synchronous: for the daemon's worker thread and for the helper's own process, never the daemon's main loop. */
export const procIo: ProcIo = {
  listProc: () => readdirSync('/proc').filter((name) => /^\d+$/.test(name)),
  readProc: (path) => orGone(() => readFileSync(path, 'utf8')),
  readLink: (path) => orGone(() => readlinkSync(path)),
  listFds: (pid) => orGone(() => readdirSync(`/proc/${pid}/fd`)) ?? [],
  cores: () => cpus().length,
  now: Date.now,
};
