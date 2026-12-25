// hive.boot-error (#1321): why the daemon that just failed did not boot, for the launcher that waits for it. The daemon's only other word is
// hive.log, where the reason has no code and sits among everything else. Neither function throws: a home that cannot be written leaves no
// record, and the window then says the Hive gave no reason.
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomically } from './daemon-files.js';
import { MESSAGE_MAX } from './log.js';
import { type Reason, ReasonError, reasonOf } from './reason.js';

export const BOOT_ERROR_FILE = 'hive.boot-error';

export interface BootError { pid: number; message: string; reason?: Reason }
export type BootFailure = Omit<BootError, 'pid'>;

export const failureOf = (err: Error): BootFailure =>
  ({ message: err.message.slice(0, MESSAGE_MAX), ...(err instanceof ReasonError ? { reason: err.reason } : {}) });

export function writeBootError(home: string, err: Error): void {
  const record: BootError = { pid: process.pid, ...failureOf(err) };
  try {
    writeAtomically(join(home, BOOT_ERROR_FILE), `${JSON.stringify(record)}\n`);
  } catch {
    // the boot is already failing with `err`, which run.ts logs
  }
}

// The file is this user's, but another version of the Hive may have written it: a shape or a key this one does not know is no record
function readRecord(path: string): BootError | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof raw !== 'object' || raw === null) return undefined;
    const { pid, message, reason } = raw as Record<string, unknown>;
    if (typeof pid !== 'number' || typeof message !== 'string') return undefined;
    if (reason === undefined) return { pid, message };
    const known = reasonOf(reason);
    return known && { pid, message, reason: known };
  } catch {
    return undefined; // missing is the common case: the boot did not fail, or died before it could say why
  }
}

/** The record of the daemon `pid`, removed once read; undefined for another pid's, so an earlier start's is never shown as this one's. */
export function takeBootError(home: string, pid: number | undefined): BootFailure | undefined {
  const path = join(home, BOOT_ERROR_FILE);
  const record = readRecord(path);
  if (record === undefined || record.pid !== pid) return undefined;
  try {
    rmSync(path, { force: true });
  } catch {
    // left behind: its pid keeps it from being read as another start's
  }
  const { pid: _pid, ...failure } = record;
  return failure;
}

export type BootOutcome = 'timeout' | 'exited' | 'notSpawned';

/** How a start ended without a daemon (#1321). `pid`: the child it spawned, so a caller that must not leave it behind can end it (#786).
 *  `failure`: what the daemon said before it died, or why it was not spawned. `pending`, with timeout only: the pid the next try waits for. */
export interface BootEnd {
  outcome: BootOutcome;
  pid?: number;
  failure?: BootFailure;
  pending?: number;
}

/** A start that gave no daemon: nothing was spawned, the child died, or WAIT_MS passed with it still running. */
export class DaemonBootError extends Error {
  readonly outcome: BootOutcome;
  readonly pid: number | undefined;
  readonly failure: BootFailure | undefined;
  readonly pending: number | undefined;
  constructor(message: string, { outcome, pid, failure, pending }: BootEnd, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DaemonBootError';
    this.outcome = outcome;
    this.pid = pid;
    this.failure = failure;
    this.pending = pending;
  }
}
