// A command's stop on win32 (#971). Git's sh.exe breaks the parent chain at every exec (a script such as pnpm's shim, a nohup), so neither
// taskkill /T from the pty's root nor a search by command line reaches what a command started: the Windows lane left the child alive with
// both. MSYS shows each process's environ as Linux does, and every one inherits the run's HIVE_PTY_ID, so they are found by it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { killTree } from './kill-tree.js';
import { posixShell } from './posix-shell.js';
import type { Exec } from './types.js';

const LIST_CAP_MS = 5_000; // a hung sh.exe must not hold the stop: the pty is killed after it
const execFileAsync = promisify(execFile);
const hiddenExec: Exec = (file, args, opts) => execFileAsync(file, args, { windowsHide: true, ...opts });

/** $1 is the pty id. Prints the Windows pid of each MSYS process of the run, one per line; one gone meanwhile prints an empty line. No
 *  backslash: sh.exe collapses a doubled one. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own expansion
export const LIST_SCRIPT = 'for f in $(grep -lzxF "HIVE_PTY_ID=$1" /proc/[0-9]*/environ 2>/dev/null); do cat "${f%/environ}/winpid" 2>/dev/null; echo; done';

/** Ends every process of the run `ptyId`, each with its tree, which takes the native ones (node, a hidden console's) an MSYS process
 *  started. Rejects when the listing fails. Known limit: a native process whose native parent already exited is not found. */
export async function stopOnWindows(ptyId: string, exec: Exec = hiddenExec, shell: string = posixShell().shell): Promise<void> {
  const { stdout } = await exec(shell, ['-c', LIST_SCRIPT, 'sh', ptyId], { timeout: LIST_CAP_MS });
  const pids = stdout.split(/\s+/).filter((text) => /^\d+$/.test(text)).map(Number);
  await Promise.all(pids.map((pid) => killTree(pid, 'win32', exec)));
}
