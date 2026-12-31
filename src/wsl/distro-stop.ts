// A command's stop inside a distro (#971). The pty's process on the host is wsl.exe, whose pid says nothing about the processes inside, so
// they are found by the HIVE_PTY_ID each inherited from its run: no pid to record or to go stale, and a child that left the group is found too.
import { type Machine, MachineError } from '../machine.js';

export const DISTRO_STOP_CAP_MS = 5_000;
// The script's own exits. NO_TOOLS_EXIT: no grep that reads /proc's NUL-separated lines (BusyBox's), whose empty answer would read as nothing left
const LEFT_OVER_EXIT = 1;
const NO_TOOLS_EXIT = 2;
const REASONS: Readonly<Record<string, string>> = { [LEFT_OVER_EXIT]: 'some outlived SIGKILL', [NO_TOOLS_EXIT]: 'it has no GNU grep to find them with' };

/** $1 is the pty id. A hangup to all of them, up to 2 s to end by themselves, then SIGKILL in up to five passes, which catch a child started
 *  during a search. $p is unquoted on purpose: a list of pids. No backslash: Git for Windows' sh.exe collapses a doubled one. */
export const STOP_SCRIPT = `printf x | grep -qzxF x 2>/dev/null && command -v cut >/dev/null || exit ${NO_TOOLS_EXIT}
found() { p=$(grep -lzxF "HIVE_PTY_ID=$1" /proc/[0-9]*/environ 2>/dev/null | cut -d/ -f3); [ -n "$p" ]; }
found "$1" || exit 0
kill -HUP $p 2>/dev/null
n=0
while [ $n -lt 20 ]; do sleep 0.1; found "$1" || exit 0; n=$((n+1)); done
n=0
while [ $n -lt 5 ]; do kill -KILL $p 2>/dev/null; sleep 0.1; found "$1" || exit 0; n=$((n+1)); done
exit ${LEFT_OVER_EXIT}`;

/** Ends every process of the run `ptyId` in the machine's distro. Rejects when some are left, when the distro cannot be asked, or with no
 *  answer within `capMs`: a race here on the host, since the exec itself may be waiting for a helper that is gone. */
export async function stopInDistro(machine: Pick<Machine, 'exec'>, ptyId: string, capMs = DISTRO_STOP_CAP_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${capMs} ms`)), capMs);
  });
  try {
    await Promise.race([machine.exec('sh', ['-c', STOP_SCRIPT, 'sh', ptyId]), cap]);
  } catch (err) {
    // execFile's message is the whole script, which says nothing on the error bar
    if (err instanceof MachineError && typeof err.code === 'number') throw new Error(REASONS[err.code] ?? `the stop script failed with ${err.code}`, { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
