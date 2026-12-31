// A tree's kill (#637): a timeout, an output cap or a stop on a formatter, a checker or a worktree RUN step must reach what the process
// started, not only the process. Off win32 that is the process group `detached` gave the child; win32 has no process group, so taskkill /T
// walks the parent tree instead, and the spawn stays out of `detached` there (see treeSpawnOptions).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Exec } from './types.js';

const execFileAsync = promisify(execFile);
// taskkill is a console program: hidden, or every kill from the detached daemon flashes a window
const TASKKILL_CAP_MS = 10_000; // a hung taskkill must not hold its handle open forever
const hiddenExec: Exec = (file, args) => execFileAsync(file, args, { windowsHide: true, timeout: TASKKILL_CAP_MS });

/** How long a stopped command has to end by itself (#971), as `docker compose up` stops its containers on the hangup. */
export const STOP_GRACE_MS = 2_000;
const STOP_POLL_MS = 50;

export interface TreeSpawnOptions { detached: boolean; windowsHide: true }

/** A killable tree's spawn options. Off win32, a process group of its own. On win32 not detached: DETACHED_PROCESS drops the console and
 *  Windows then ignores CREATE_NO_WINDOW, so every console grandchild (pnpm, node, git) would open a window. windowsHide gives the child a
 *  hidden console its children inherit, and staying in libuv's job means the run dies with the daemon. */
export const treeSpawnOptions = (platform: NodeJS.Platform): TreeSpawnOptions => ({ detached: platform !== 'win32', windowsHide: true });

const isKillable = (pid: number | undefined): pid is number => pid !== undefined && Number.isInteger(pid) && pid > 0;

// False when nothing is left to reach: ESRCH, or the EPERM macOS answers for a group with only zombies in it
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Kills `pid` and what it started. Never rejects: the callers fire it and settle at once (`void killTree(...)`), and a tree already gone
 *  is the common case after a race with the exit. Known limit on win32: a grandchild whose parent already exited is not found. */
export async function killTree(pid: number | undefined, platform: NodeJS.Platform, exec: Exec = hiddenExec): Promise<void> {
  if (!isKillable(pid)) return;
  if (platform === 'win32') {
    try {
      await exec('taskkill', ['/T', '/F', '/PID', String(pid)]);
    } catch {
      // exit 128: already gone; any other failure leaves nothing more to try
    }
    return;
  }
  signalGroup(pid, 'SIGKILL');
}

/** Ends `pid`'s tree as a stop does (#971): off win32 a hangup to its group, then SIGKILL to what is still there after STOP_GRACE_MS, which
 *  reaches a `nohup` child too. The group's number cannot be reused while a member lives. win32 has no gentle equivalent: killTree. Never
 *  rejects. Known limits: a child that left the group (`setsid`) is not reached, and one of another user (`sudo`) cannot
 *  be signalled, which reads as gone. */
export async function stopTree(pid: number | undefined, platform: NodeJS.Platform, exec: Exec = hiddenExec): Promise<void> {
  if (!isKillable(pid)) return;
  if (platform === 'win32') return killTree(pid, platform, exec);
  const deadline = performance.now() + STOP_GRACE_MS;
  let isLeft = signalGroup(pid, 'SIGHUP');
  while (isLeft && performance.now() < deadline) {
    await sleep(STOP_POLL_MS);
    isLeft = signalGroup(pid, 0);
  }
  if (isLeft) signalGroup(pid, 'SIGKILL');
}
