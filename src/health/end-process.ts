// The end of one process without an activity (#981), where its table is read: the worker thread, or a distro's helper, so only pure code and types.
// A pid is reused, so the identity is read again right before each signal. Its children are not ended with it: each has its own entry.
import { isProvenRow } from './attribution.js';
import type { EndOutcome, EndTarget, ProcessTable } from './types.js';

export const END_GRACE_MS = 2_000;
const POLL_MS = 50;
const NO_SUCH_PROCESS = 'ESRCH';

export interface EndIo {
  signal(pid: number, signal: NodeJS.Signals | 0): void; // throws as process.kill does
  sleep(ms: number): Promise<unknown>;
}
export interface EndDeps extends EndIo {
  read(): Promise<ProcessTable | undefined>; // a new table; undefined: a failed read
  isOver(): boolean; // whoever asked has given up: nothing is signalled any more
  platform: NodeJS.Platform;
}

type Found = 'same' | Exclude<EndOutcome, 'ended'>;
async function find({ read, platform }: EndDeps, { pid, startKey, ptyId, bootId }: EndTarget): Promise<Found> {
  const table = await read();
  if (table === undefined) return 'failed';
  const row = table.bootId === bootId ? table.rows.find((at) => at.pid === pid && at.startKey === startKey) : undefined;
  if (row === undefined) return 'gone';
  return row.ptyId === ptyId && isProvenRow(row, platform) ? 'same' : 'unproven'; // a live pty may hold it by now
}

type Sent = 'sent' | 'gone' | 'failed';
function send({ signal }: EndIo, pid: number, name: NodeJS.Signals | 0): Sent {
  try {
    signal(pid, name);
    return 'sent';
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === NO_SUCH_PROCESS ? 'gone' : 'failed';
  }
}

async function leaves(deps: EndDeps, pid: number): Promise<boolean> {
  for (let waited = 0; waited < END_GRACE_MS; waited += POLL_MS) {
    await deps.sleep(POLL_MS);
    if (send(deps, pid, 0) === 'gone') return true;
  }
  return false;
}

/** Asks the process to end, and kills it when it is still there, and still itself, after its grace. Node's SIGTERM on Windows is already the kill. */
export async function endProcess(deps: EndDeps, target: EndTarget): Promise<EndOutcome> {
  const found = await find(deps, target);
  if (found !== 'same') return found;
  const asked = deps.isOver() ? 'failed' : send(deps, target.pid, 'SIGTERM');
  if (asked !== 'sent') return asked;
  if (await leaves(deps, target.pid)) return 'ended';
  const still = await find(deps, target);
  if (still === 'failed') return 'failed'; // it may still run
  if (still !== 'same') return 'ended'; // another process has the pid, or it is a zombie, which shows no tag
  return deps.isOver() || send(deps, target.pid, 'SIGKILL') === 'failed' ? 'failed' : 'ended';
}
