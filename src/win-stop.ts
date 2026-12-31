// A command's stop on win32 (#971). Git's sh.exe breaks the parent chain at every exec (a script such as pnpm's shim, a nohup), so neither
// taskkill /T from the pty's root nor a search by command line reaches what a command started: the Windows lane left the child alive with
// both. MSYS shows each process's environ as Linux does, and every one inherits the run's HIVE_PTY_ID, so they are found by it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { killTree } from './kill-tree.js';
import { posixShell } from './posix-shell.js';
import type { Exec } from './types.js';

const EXEC_CAP_MS = 5_000; // a hung sh.exe or taskkill must not hold the stop: the pty is killed after it
const MAX_PASSES = 5;
const STOP_CAP_MS = 5_000; // no new pass after it: what waits for the stop waits for every pass
const execFileAsync = promisify(execFile);
const hiddenExec: Exec = (file, args, opts) => execFileAsync(file, args, { windowsHide: true, timeout: EXEC_CAP_MS, ...opts });

/** $1 is the pty id. Prints the Windows pid of each MSYS process of the run, one per line; one gone meanwhile prints an empty line. The
 *  first line tries the tools: without them the list would be empty, which reads as nothing left. No backslash: sh.exe collapses a doubled one. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own expansion
export const LIST_SCRIPT = 'printf x | grep -qzxF x && command -v cat >/dev/null || exit 2; for f in $(grep -lzxF "HIVE_PTY_ID=$1" /proc/[0-9]*/environ 2>/dev/null); do cat "${f%/environ}/winpid" 2>/dev/null; echo; done';

async function listRun(ptyId: string, exec: Exec, shell: string): Promise<number[]> {
  try {
    const { stdout } = await exec(shell, ['-c', LIST_SCRIPT, 'sh', ptyId]);
    return stdout.split(/\s+/).filter((text) => /^\d+$/.test(text)).map(Number);
  } catch (err) {
    // execFile's message is the whole script, which says nothing on the error bar
    throw new Error('processes of the command may still run: the listing failed', { cause: err });
  }
}

/** Ends every process of the run `ptyId`, each with its tree, which takes the native ones (node, a hidden console's) an MSYS process
 *  started. Listed again after each pass, for a script started meanwhile and a taskkill that failed. Rejects when the listing fails or some
 *  are left. Known limit: a native process whose native parent already exited is not found. */
export async function stopOnWindows(ptyId: string, exec: Exec = hiddenExec, shell: string = posixShell().shell): Promise<void> {
  const deadline = performance.now() + STOP_CAP_MS;
  for (let pass = 0; pass < MAX_PASSES && performance.now() < deadline; pass += 1) {
    const pids = await listRun(ptyId, exec, shell);
    if (pids.length === 0) return;
    await Promise.all(pids.map((pid) => killTree(pid, 'win32', exec)));
  }
  if ((await listRun(ptyId, exec, shell)).length > 0) throw new Error('some outlived taskkill');
}
