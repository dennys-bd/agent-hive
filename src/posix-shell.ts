// The POSIX shell every shell line of the Hive runs through (#631): the pty's launch line, a worktree RUN step, a custom formatter's line.
// /bin/sh on macOS and Linux; on win32 Git for Windows' sh.exe, found from git --exec-path. A Windows without it has no shell (#1319): the
// lookup answers undefined and what needs one says so. The resolver takes the platform and its lookups, so node:test covers win32 on every OS.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { findExec } from './exec-path.js';
import { GIT_FOR_WINDOWS_URL } from './git-for-windows.js';
import { startError } from './reason.js';

export interface PosixShell { shell: string; gitRoot?: string } // gitRoot on win32 only: 3.2 and 3.5 find usr\bin's unzip and tar under it
export interface ShellLookups {
  gitExecPath(): string | undefined; // `git --exec-path`, trimmed; undefined when git is missing or fails
  exists(path: string): boolean;
}

const POSIX_SH = '/bin/sh';
/** What posixShell() throws while there is no shell (#1319): the last resort of a run whose machine passed needLine (#1320) and lost its Git since. */
export const NO_GIT = `Agent Hive needs Git for Windows (git and its sh.exe) on PATH: ${GIT_FOR_WINDOWS_URL}`;
// bin\sh.exe first: Git's launcher puts usr\bin and mingw64\bin on PATH, so curl, cat and printf are found with PATH at Git\cmd alone.
// usr\bin\sh.exe covers a MinGit or portable layout that has no launcher
const SH_PLACES = [['bin', 'sh.exe'], ['usr', 'bin', 'sh.exe']];

/** The POSIX shell of `platform`. win32: Git's root is three levels above its exec path (<root>\<mingw64|ucrt64|clangarm64>\libexec\git-core);
 *  undefined with no git or no sh.exe. */
export function resolvePosixShell(platform: NodeJS.Platform, lookups: ShellLookups): PosixShell | undefined {
  if (platform !== 'win32') return { shell: POSIX_SH };
  const execPath = lookups.gitExecPath();
  if (!execPath) return undefined;
  const gitRoot = win32.join(execPath, '..', '..', '..'); // win32.join also turns git's forward slashes into backslashes
  const shell = SH_PLACES.map((parts) => win32.join(gitRoot, ...parts)).find((path) => lookups.exists(path));
  return shell === undefined ? undefined : { shell, gitRoot };
}

// The lookup is synchronous and runs again while there is no shell: a git that hangs must not hold the server
const GIT_TIMEOUT_MS = 10_000;

/** win32's git.exe by its full path, from PATH's absolute folders only (#1319): Windows looks a bare name up in the working directory first,
 *  which a repository can choose, and the lookup repeats while the Hive runs. .EXE alone: execFileSync cannot start a batch file. */
export const findGitExe = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv, isFile?: (file: string) => boolean): string | undefined =>
  findExec('git', { platform, env: { ...env, PATHEXT: '.EXE' }, isFile });

const REAL_LOOKUPS: ShellLookups = {
  gitExecPath: () => {
    const git = findGitExe(process.platform, process.env);
    if (git === undefined) return undefined;
    try {
      return execFileSync(git, ['--exec-path'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: GIT_TIMEOUT_MS }).trim() || undefined;
    } catch {
      return undefined; // a git that fails or hangs: no shell
    }
  },
  exists: existsSync,
};

export type FindShell = () => PosixShell | undefined;

/** A lookup that keeps a found shell and never a miss (#1319): a Git installed while the Hive runs is found with no restart. Each call after a
 *  miss runs git again, so it is called where the shell itself is needed, never to read another fact. */
export function createFindShell(platform: NodeJS.Platform, lookups: ShellLookups): FindShell {
  let found: PosixShell | undefined;
  return () => {
    found ??= resolvePosixShell(platform, lookups);
    return found;
  };
}

/** This process's POSIX shell, or undefined on a Windows without Git for Windows. */
export const findPosixShell: FindShell = createFindShell(process.platform, REAL_LOOKUPS);

/** The shell for a caller that cannot go on without one: a missing one throws the line naming Git for Windows. */
export function posixShell(find: FindShell = findPosixShell): PosixShell {
  const found = find();
  if (found === undefined) throw startError('start.problem.gitMissing', NO_GIT);
  return found;
}

/** What every line run through sh.exe gets in its env on win32 (#631): MSYS would rewrite an argument that looks like a POSIX path
 *  (/hooks/exit) when sh.exe starts a native .exe, and the Hive's own arguments must arrive as written. */
export const posixShellEnv = (platform: NodeJS.Platform): Record<string, string> => (platform === 'win32' ? { MSYS2_ARG_CONV_EXCL: '*' } : {});
