// The AppImage's FUSE mount (#1161): the runtime unmounts it once the process that launched the AppImage exits, and a daemon still running
// from it then loses dist/, assets/ and vendor/. The daemon outlives the window, so it runs from a copy of the AppDir that outlives the mount.
// Plain Node: daemon.ts (bin/hive.js and the viewer) and main.ts import it.
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, sep } from 'node:path';
import { startError } from './reason.js';

const COPY_ROOT = ['agent-hive', 'app'] as const; // under the cache: one folder per AppImage build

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

/** env minus the AppImage's own variables and every ':'-list entry under appDir, dropping a variable left empty: the launcher puts the
 *  mount into PATH-like lists, and the daemon and its workers outlive the mount. Linux only, so ':' and '/' are the separators. */
export function withoutMount(env: NodeJS.ProcessEnv, appDir: string): NodeJS.ProcessEnv {
  const underMount = (entry: string): boolean => entry === appDir || entry.startsWith(`${appDir}/`);
  const kept: [string, string][] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || name === 'APPIMAGE' || name === 'APPDIR') continue;
    if (!value.includes(appDir)) { kept.push([name, value]); continue; }
    const entries = value.split(':').filter((entry) => !underMount(entry));
    if (entries.length > 0) kept.push([name, entries.join(':')]);
  }
  return Object.fromEntries(kept);
}

/** XDG_CACHE_HOME, or ~/.cache when it is unset or not absolute: the copy is derived data, so it stays out of the Hive home. */
export function appCacheDir(env: NodeJS.ProcessEnv, home: string): string {
  const xdg = env.XDG_CACHE_HOME;
  return isPosixAbsolute(xdg) ? xdg : posix.join(home, '.cache');
}

// The rename is the commit point: a folder named after the build is a complete copy when made, and of two viewers starting at once the loser drops its
// own temp folder and uses the winner's. verbatimSymlinks keeps a relative link relative; Node otherwise rewrites it to an absolute path into
// the mount, which dies with it.
function copyOnce(appDir: string, target: string): void {
  const temp = `${target}.tmp-${process.pid}`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    rmSync(temp, { recursive: true, force: true }); // a crashed run with a reused pid left it: cpSync would merge into its stale files
    cpSync(appDir, temp, { recursive: true, verbatimSymlinks: true });
    renameSync(temp, target);
  } catch (err) {
    rmSync(temp, { recursive: true, force: true });
    if (existsSync(target)) return; // another viewer's rename won
    const detail = err instanceof Error ? err.message : String(err);
    throw startError('start.problem.appImageCopy', `could not copy the AppImage to ${target}: ${detail}`, { target, detail }, { cause: err });
  }
}

// A copy that exists but lacks its executable or run.js was damaged after its rename (a cache cleaner): renames are atomic, so another
// viewer's fresh copy is never seen half made, and only a truly damaged copy is moved aside here. Moved before removal, so the name is free
// at once and a viewer that loses this rename to another (ENOENT) has nothing left to do.
function dropDamaged(target: string): void {
  const stale = `${target}.stale-${process.pid}`;
  try {
    renameSync(target, stale);
  } catch {
    return; // another viewer moved it first
  }
  rmSync(stale, { recursive: true, force: true });
}

// One plain segment: the name becomes a folder under the cache, and the catch of copyOnce removes `<target>.tmp-<pid>` recursively
const COPY_NAME = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

/** The AppImage build's copy name: its version plus the file's size and mtime, so a rebuild at the same version gets a copy of its own. */
export function copyName(version: string, appImage: { size: number; mtimeMs: number }): string {
  return `${version}-${appImage.size}-${Math.trunc(appImage.mtimeMs)}`;
}

/** The daemon's executable and run.js in <cacheDir>/agent-hive/app/<name>/, copied from appDir on this build's first call and reused
 *  after while both files are there. Both paths are rebased from appDir, never rebuilt, so no layout of electron-builder's AppDir is written
 *  here; a path outside appDir (an APPDIR inherited from another AppImage) answers the plain launch.
 *  ponytail: one copy per build run accumulates (~300 MB each); prune on a build change once the daemon restarts on upgrade. */
export function extractedLaunch(appDir: string, cacheDir: string, name: string, execPath: string, runJs: string): Launch {
  if (!COPY_NAME.test(name)) throw startError('start.problem.appImageName', `the AppImage copy name ${JSON.stringify(name)} is not one plain path segment`, { name });
  const inside = (file: string): string | undefined => {
    const rel = relative(appDir, file);
    return rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? undefined : rel;
  };
  const execRel = inside(execPath);
  const runRel = inside(runJs);
  if (execRel === undefined || runRel === undefined) return { execPath, runJs };
  const target = join(cacheDir, ...COPY_ROOT, name);
  const launch = { execPath: join(target, execRel), runJs: join(target, runRel) };
  if (existsSync(launch.execPath) && existsSync(launch.runJs)) return launch;
  if (existsSync(target)) dropDamaged(target);
  copyOnce(appDir, target);
  return launch;
}
