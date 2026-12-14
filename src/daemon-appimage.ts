// The AppImage's FUSE mount (#1161): the runtime unmounts it once the process that launched the AppImage exits, and a daemon still running
// from it then loses dist/, assets/ and vendor/. The daemon outlives the window, so it runs from a copy of the AppDir that outlives the mount.
// Plain Node: daemon.ts (bin/hive.js and the viewer) and main.ts import it.
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';

const COPY_ROOT = ['agent-hive', 'app'] as const; // under the cache: one folder per app version

/** The executable and the run.js a daemon is spawned with. */
export interface Launch {
  execPath: string;
  runJs: string;
}

// The runtime's variables and XDG's are POSIX paths whatever OS the test runs on; empty or relative counts as unset, as hiveHome does
const isPosixAbsolute = (value: string | undefined): value is string => value !== undefined && posix.isAbsolute(value);

/** Whether this process runs inside an AppImage: the runtime sets APPIMAGE (the file) and APPDIR (its mount), on linux only. */
export function isAppImage(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  return platform === 'linux' && isPosixAbsolute(env.APPIMAGE) && isPosixAbsolute(env.APPDIR);
}

/** XDG_CACHE_HOME, or ~/.cache when it is unset or not absolute: the copy is derived data, so it stays out of the Hive home. */
export function appCacheDir(env: NodeJS.ProcessEnv, home: string): string {
  const xdg = env.XDG_CACHE_HOME;
  return isPosixAbsolute(xdg) ? xdg : posix.join(home, '.cache');
}

// The rename is the commit point: a folder named <version> is always a complete copy, and of two viewers starting at once the loser drops its
// own temp folder and uses the winner's. verbatimSymlinks keeps a relative link relative; Node otherwise rewrites it to an absolute path into
// the mount, which dies with it.
function copyOnce(appDir: string, target: string): void {
  const temp = `${target}.tmp-${process.pid}`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    cpSync(appDir, temp, { recursive: true, verbatimSymlinks: true });
    renameSync(temp, target);
  } catch (err) {
    rmSync(temp, { recursive: true, force: true });
    if (existsSync(target)) return; // another viewer's rename won
    throw new Error(`could not copy the AppImage to ${target}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/** The daemon's executable and run.js in <cacheDir>/agent-hive/app/<version>/, copied from appDir on this version's first call and reused
 *  after. Both paths are rebased from appDir, never rebuilt, so no layout of electron-builder's AppDir is written here.
 *  ponytail: one copy per installed version accumulates (~300 MB each); prune on a version change once the daemon restarts on upgrade. */
export function extractedLaunch(appDir: string, cacheDir: string, version: string, execPath: string, runJs: string): Launch {
  const target = join(cacheDir, ...COPY_ROOT, version);
  if (!existsSync(target)) copyOnce(appDir, target);
  const rebase = (file: string): string => join(target, relative(appDir, file));
  return { execPath: rebase(execPath), runJs: rebase(runJs) };
}
