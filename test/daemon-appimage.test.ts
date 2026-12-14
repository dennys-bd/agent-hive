import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { appCacheDir, copyName, extractedLaunch, isAppImage, type Launch } from '../src/daemon-appimage.js';
import { assertMode, NO_POSIX_FAULTS } from './posix-only.js';
import { type AfterHost, tempDir } from './temp-dir.js';

const MOUNTED = { APPIMAGE: '/home/u/Apps/agent-hive-1.2.3-x64.AppImage', APPDIR: '/tmp/.mount_agent-abc123' };
const VERSION = '1.2.3';
const EXEC_TEXT = '#!/bin/sh\n';
const RUN_TEXT = 'export {};\n';

test('isAppImage holds only on linux with APPIMAGE and APPDIR both absolute (#1161)', () => {
  assert.equal(isAppImage('linux', MOUNTED), true);
  assert.equal(isAppImage('darwin', MOUNTED), false);
  assert.equal(isAppImage('win32', MOUNTED), false);
  assert.equal(isAppImage('linux', { APPDIR: MOUNTED.APPDIR }), false);
  assert.equal(isAppImage('linux', { APPIMAGE: MOUNTED.APPIMAGE }), false);
  assert.equal(isAppImage('linux', { ...MOUNTED, APPDIR: '' }), false);
  assert.equal(isAppImage('linux', { ...MOUNTED, APPIMAGE: '' }), false);
  assert.equal(isAppImage('linux', { ...MOUNTED, APPDIR: 'mount' }), false);
  assert.equal(isAppImage('linux', { ...MOUNTED, APPIMAGE: 'agent-hive.AppImage' }), false);
});

test('appCacheDir is XDG_CACHE_HOME when absolute, else ~/.cache (#1161)', () => {
  assert.equal(appCacheDir({ XDG_CACHE_HOME: '/data/cache' }, '/home/u'), '/data/cache');
  assert.equal(appCacheDir({}, '/home/u'), '/home/u/.cache');
  assert.equal(appCacheDir({ XDG_CACHE_HOME: '' }, '/home/u'), '/home/u/.cache');
  assert.equal(appCacheDir({ XDG_CACHE_HOME: 'cache' }, '/home/u'), '/home/u/.cache');
});

interface Fixture {
  appDir: string;
  cacheDir: string;
  execPath: string;
  runJs: string;
  copy: string; // where the copy of VERSION lands
}

// A stand-in for the mounted AppDir: an executable at its root, run.js deep inside, and a relative link, which must keep pointing inside the copy
async function fixture(t: AfterHost): Promise<Fixture> {
  const root = await tempDir(t, 'appimage-');
  const appDir = join(root, 'mount');
  const runDir = join(appDir, 'resources', 'app', 'dist', 'src');
  await mkdir(runDir, { recursive: true });
  const execPath = join(appDir, 'agent-hive');
  await writeFile(execPath, EXEC_TEXT, { mode: 0o755 });
  const runJs = join(runDir, 'run.js');
  await writeFile(runJs, RUN_TEXT);
  await symlink('run.js', join(runDir, 'linked.js'));
  const cacheDir = join(root, 'cache');
  return { appDir, cacheDir, execPath, runJs, copy: join(cacheDir, 'agent-hive', 'app', VERSION) };
}

const launchOf = (f: Fixture): Launch => extractedLaunch(f.appDir, f.cacheDir, VERSION, f.execPath, f.runJs);

test('the first call copies the AppDir and answers the executable and run.js rebased onto the copy (#1161)', async (t) => {
  const f = await fixture(t);
  const launch = launchOf(f);
  assert.deepEqual(launch, { execPath: join(f.copy, 'agent-hive'), runJs: join(f.copy, 'resources', 'app', 'dist', 'src', 'run.js') });
  assert.equal(await readFile(launch.execPath, 'utf8'), EXEC_TEXT);
  assert.equal(await readFile(launch.runJs, 'utf8'), RUN_TEXT);
  // a link rewritten to an absolute path would point into the mount, which is gone once the launcher exits
  assert.equal(await readlink(join(f.copy, 'resources', 'app', 'dist', 'src', 'linked.js')), 'run.js');
  await assertMode(t, launch.execPath, 0o755, 'the copied executable still runs');
});

test('a second call reuses the copy as is, without copying again (#1161)', async (t) => {
  const f = await fixture(t);
  launchOf(f);
  await writeFile(join(f.copy, 'marker'), 'kept');
  await writeFile(join(f.appDir, 'added-later'), 'never copied');
  assert.equal(launchOf(f).execPath, join(f.copy, 'agent-hive'));
  assert.equal(await readFile(join(f.copy, 'marker'), 'utf8'), 'kept');
  assert.equal(existsSync(join(f.copy, 'added-later')), false);
});

test('a leftover temp folder of an interrupted copy is ignored, and this call leaves no temp folder (#1161)', async (t) => {
  const f = await fixture(t);
  const leftover = `${f.copy}.tmp-999999`;
  await mkdir(leftover, { recursive: true });
  await writeFile(join(leftover, 'half'), 'x');
  launchOf(f);
  assert.equal(await readFile(join(f.copy, 'agent-hive'), 'utf8'), EXEC_TEXT);
  assert.equal(existsSync(join(f.copy, 'half')), false);
  assert.equal(existsSync(`${f.copy}.tmp-${process.pid}`), false);
});

test('a copy into an unwritable cache throws with the target path (#1161)', { skip: NO_POSIX_FAULTS }, async (t) => {
  const f = await fixture(t);
  await mkdir(f.cacheDir);
  await chmod(f.cacheDir, 0o500);
  t.after(() => chmod(f.cacheDir, 0o700)); // before tempDir's removal, which it queues behind every later hook
  assert.throws(() => launchOf(f), (err: Error) => err.message.includes(f.copy));
  assert.equal(existsSync(f.copy), false);
});

test('a copy missing its executable or run.js is made again, never spawned from (#1161)', async (t) => {
  const f = await fixture(t);
  const first = launchOf(f);
  await rm(first.runJs); // a cache cleaner took part of it
  const again = launchOf(f);
  assert.equal(await readFile(again.runJs, 'utf8'), RUN_TEXT);
  assert.equal(await readFile(again.execPath, 'utf8'), EXEC_TEXT);
});

test('a temp folder left by this same pid is emptied before the copy, so nothing stale is merged in (#1161)', async (t) => {
  const f = await fixture(t);
  const mine = `${f.copy}.tmp-${process.pid}`;
  await mkdir(mine, { recursive: true });
  await writeFile(join(mine, 'stale'), 'x');
  launchOf(f);
  assert.equal(existsSync(join(f.copy, 'stale')), false);
});

test('an executable or run.js outside appDir answers the plain launch and copies nothing (#1161)', async (t) => {
  const f = await fixture(t);
  const outside = join(f.cacheDir, '..', 'elsewhere', 'node');
  assert.deepEqual(extractedLaunch(f.appDir, f.cacheDir, VERSION, outside, f.runJs), { execPath: outside, runJs: f.runJs });
  assert.equal(existsSync(f.copy), false);
});

test('a copy name that is not one plain path segment is refused (#1161)', async (t) => {
  const f = await fixture(t);
  for (const name of ['', '..', '../x', 'a/b', '.hidden']) {
    assert.throws(() => extractedLaunch(f.appDir, f.cacheDir, name, f.execPath, f.runJs), /copy name/, name);
  }
});

test('copyName is the version plus the AppImage file size and whole-ms mtime, so a rebuild at one version gets its own copy (#1161)', () => {
  assert.equal(copyName('1.2.3', { size: 1000, mtimeMs: 1700000000123.75 }), '1.2.3-1000-1700000000123');
  assert.notEqual(copyName('1.2.3', { size: 1000, mtimeMs: 1 }), copyName('1.2.3', { size: 1001, mtimeMs: 1 }));
});

test('a copy missing its executable is moved aside and made again; a child whose name starts with .. still counts as inside (#1161)', async (t) => {
  const f = await fixture(t);
  await rm(launchOf(f).execPath);
  assert.equal(await readFile(launchOf(f).execPath, 'utf8'), EXEC_TEXT);
  assert.equal(existsSync(`${f.copy}.stale-${process.pid}`), false);
  const odd = join(f.appDir, '..odd', 'run.js');
  await mkdir(join(f.appDir, '..odd'));
  await writeFile(odd, RUN_TEXT);
  assert.equal(extractedLaunch(f.appDir, f.cacheDir, VERSION, f.execPath, odd).runJs, join(f.copy, '..odd', 'run.js'));
});
