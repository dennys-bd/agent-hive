import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';

// The design keeps the modes in the code and lets the profile protect the home ("Files: modes stay, the profile protects")
export const NO_POSIX_MODES: string | false = process.platform === 'win32' && 'win32 has no POSIX mode bits: stat().mode & 0o777 is always 0o666';
// The code paths these tests cover are platform-neutral; only the way they make the call fail is POSIX (#655 decision 5)
export const NO_POSIX_FAULTS: string | false = process.platform === 'win32' && 'win32 ignores chmod for the file\'s owner and has no mkfifo: the call meant to fail succeeds there';

const MODE_BITS = 0o777;

/** The mode check as a subtest skipped on win32: the caller's other assertions still run there. Await it before the file can change. */
export async function assertMode(t: TestContext, path: string, mode: number, message?: string): Promise<void> {
  await t.test(`mode 0${mode.toString(8)}${message === undefined ? '' : ` (${message})`}`, { skip: NO_POSIX_MODES }, async () => {
    assert.equal((await stat(path)).mode & MODE_BITS, mode, message);
  });
}
// #806: Node's kill on win32 is TerminateProcess, and a console Ctrl-C reaches Git's sh.exe launcher too: no trap of the shim's sees either
export const NO_POSIX_SIGNALS: string | false = process.platform === 'win32' && 'win32 sends no POSIX signal: Node\'s kill is TerminateProcess, which no trap of the shim\'s sees';
// #806 decision 15: whether stty works under sh.exe in a ConPTY is the lane's own question, checked either way in command-shim-win32.test.ts
export const NO_POSIX_TTY: string | false = process.platform === 'win32' && 'a ConPTY may refuse sh.exe\'s stty: command-shim-win32.test.ts checks the wait\'s key there either way';
// #806: Git's bin\sh.exe is a launcher, so the shim runs in its child: the Windows pid it sends is that child's, never the one Node started
export const SH_LAUNCHER: string | false = process.platform === 'win32' && 'Git\'s bin\\sh.exe is a launcher: the shim\'s Windows pid is its child\'s, not the pid Node started';
// #806 decision 15: the feasibility tests need Git's bash, PowerShell and a ConPTY, which only the Windows lane has
export const ONLY_WIN32: string | false = process.platform !== 'win32' && 'Windows only: Git\'s bash, PowerShell and a ConPTY run on the Windows lane (#806)';
// #876: whether Git's sh.exe reads a ConPTY stdin as a terminal ([ -t 0 ]) is not proven, so the copilot shim's terminal tests run on POSIX only
export const MSYS_TTY: string | false = process.platform === 'win32' && 'MSYS\'s [ -t 0 ] over a ConPTY is not proven: the copilot shim\'s terminal check is tested on POSIX only';
// #931: a wsl: workspace's path is checked as POSIX on every host, and the lane's temp repo is a C:\ path the parse refuses (win32's reason is not_supported anyway)
export const POSIX_TEMP_REPO: string | false = process.platform === 'win32' && 'a wsl: workspace needs a POSIX path, and the temp repo on win32 is a C:\\ path the parse refuses';
// #961: the fake gh is a #!/bin/sh file found on PATH; win32 runs no shebang script by its bare name
export const NO_SH_SCRIPT: string | false = process.platform === 'win32' && 'win32 runs no shebang script as gh: the fake gh is a sh file found on PATH';
// #945: the fake getent is a #!/bin/sh file found on PATH by the login shell line; whether Git's sh.exe runs an extensionless script there is not proven
export const NO_FAKE_GETENT: string | false = process.platform === 'win32' && 'the fake getent is a sh file found on PATH: Git\'s sh.exe running it by its bare name is not proven';
// #1216: a ConPTY paints the screen again on a resize and node there sees no SIGWINCH; test/pty-spawn.test.ts checks that repaint on the Windows lane
export const NO_SIGWINCH: string | false = process.platform === 'win32' && 'win32 has no SIGWINCH: a node program there sees no resize event, the Windows lane checks the repaint instead';
// #1345: off win32 the helper kills its process's group; taskkill /T walks from a parent, so it misses the child of one already gone
export const NO_PROCESS_GROUP: string | false = process.platform === 'win32' && 'win32 has no process group: taskkill cannot find the child of a parent already gone';
// #1338: these lines run under a login shell with /bin/sh behind it; the wsl-* lanes run them in a real distro from Windows
export const NO_LOGIN_SHELL: string | false = process.platform === 'win32' && 'win32 has no login shell of its own: the wsl-* lanes run these lines in a real distro';

// #1348: a distro's own paths are POSIX, and wsl-machine.test.ts' distro has a temp folder as its home, a C:\ path on the lane. The wsl-* lanes run it for real
export const POSIX_DISTRO_HOME: string | false = process.platform === 'win32' && 'the fake distro\'s home on win32 is a C:\\ path, which no POSIX rule calls absolute';

// #1314: the fixture archive's node is a #!/bin/sh file the distro's lines run by its path; the wsl-* lanes bring the real one from Windows
export const NO_SCRIPT_NODE: string | false = process.platform === 'win32' && 'the fixture\'s node is a sh file run by its path: the wsl-* lanes bring the real Node from Windows';

// #971: the hangup and the group it goes to; on win32 the stop is taskkill, which kill-tree.test.ts checks through its exec
export const NO_HANGUP: string | false = process.platform === 'win32' && 'win32 has no SIGHUP and no process group: a stop there is taskkill';

// #971: the distro's stop reads /proc and its test starts a setsid child; macOS has neither, and the wsl-* lanes run it in a real distro
export const ONLY_LINUX: string | false = process.platform !== 'linux' && 'Linux only: the script reads /proc, and the test starts a setsid child';

// #978: macOS and Linux show a process's environment, so a child whose parent died is still found by its HIVE_PTY_ID
export const NO_ENVIRON: string | false = process.platform === 'win32' && 'win32 shows no process\'s environment: a native child whose parent died cannot be found';

// #977: koffi's binary package is installed on Windows x64 alone, so the real reads run on the Windows lane
export const ONLY_WIN32_X64: string | false = (process.platform !== 'win32' || process.arch !== 'x64') && 'Windows x64 only: the native library of the health reads is installed nowhere else (#977)';
