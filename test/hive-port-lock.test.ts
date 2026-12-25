import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { acquireLock, readDaemonPort, readDaemonSecret, readLockPid, releaseLock, removeDaemonSecret, writeDaemonPort } from '../src/daemon-files.js';
import { bootHive } from '../src/hive.js';
import { createFindShell, type FindShell } from '../src/posix-shell.js';
import { pwshQuote } from '../src/pwsh-quote.js';
import { SECRET_HEADER } from '../src/secret.js';
import { combConfig, getFreePort, LOCAL_STAGES, tempHive } from './fakes.js';
import { tempDir, type AfterHost } from './temp-dir.js';
import { assertMode } from './posix-only.js';
import { fixedDetected } from './fixtures/detected.js';

// The daemon's port and lock in its home (#466), through the real boot: a Comb with no source on a temp git repo, zero workers, no gh, no claude.
async function hiveWithConfig(t: AfterHost, extra: Record<string, unknown> = {}): Promise<{ home: string; repo: string }> {
  const { home, repo } = await tempHive(t);
  await writeFile(join(home, 'hive.config.json'), JSON.stringify(combConfig({ stages: LOCAL_STAGES, path: repo, maxConcurrent: 0, ...extra })));
  return { home, repo };
}
// #657: an empty home boots on the starting config; a file without sleepNotice is setup mode
const SETUP_MODE = { sleepNotice: undefined };

test('in hive mode hooks.json names the port listen() bound, written after the bind (#466)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const hive = await bootHive(home);
  t.after(() => hive.server.close());
  assert.notEqual(hive.port, 0);
  assert.match(await readFile(join(home, 'hooks.json'), 'utf8'), new RegExp(`127\\.0\\.0\\.1:${hive.port}/hooks/event`), 'every worker\'s hooks reach the daemon actually listening');
});

test('bootHive records the bound port in <home>/hive.port (0600), in hive mode and in setup mode (#466)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const hive = await bootHive(home);
  t.after(() => hive.server.close());
  assert.equal(await readFile(join(home, 'hive.port'), 'utf8'), `${hive.port}\n`);
  await assertMode(t, join(home, 'hive.port'), 0o600); // win32: no POSIX mode bits

  const { home: empty } = await hiveWithConfig(t, SETUP_MODE); // a file that fails to parse: setup mode, on a free port of its own
  const setup = await bootHive(empty);
  t.after(() => setup.server.close());
  assert.equal(readDaemonPort(empty), setup.port);
});

test('bootHive tries the port hive.port names first; held by another listener, it binds a free one and rewrites the file (#466)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const last = await getFreePort();
  writeDaemonPort(home, last);
  const kept = await bootHive(home);
  t.after(() => kept.server.close());
  assert.equal(kept.port, last, 'the last port: the board keeps its origin');

  const holder = createNetServer();
  await new Promise<void>((resolvePromise) => holder.listen(0, '127.0.0.1', () => resolvePromise()));
  t.after(() => holder.close());
  const taken = (holder.address() as AddressInfo).port;
  const { home: moved } = await hiveWithConfig(t);
  writeDaemonPort(moved, taken);
  const elsewhere = await bootHive(moved);
  t.after(() => elsewhere.server.close());
  assert.notEqual(elsewhere.port, taken);
  assert.equal(readDaemonPort(moved), elsewhere.port, 'the next client reads the new port');
});

test('bootHive takes <home>/hive.lock with its pid (0600); a second bootHive of the same home while the first runs is refused naming that pid; a boot that fails releases the lock and leaves the file (#466, #479)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const first = await bootHive(home);
  t.after(() => first.server.close());
  const lock = join(home, 'hive.lock');
  assert.equal(await readFile(lock, 'utf8'), `${process.pid}\n`);
  await assertMode(t, lock, 0o600); // win32: no POSIX mode bits
  await assert.rejects(bootHive(home), { message: `Agent Hive já está em execução nesta home (pid ${process.pid})` });
  assert.equal(await readFile(lock, 'utf8'), `${process.pid}\n`, 'the refused boot leaves the running one\'s lock');

  const broken = await tempDir(t, 'boot-');
  await writeFile(join(broken, 'hive.config.json'), '{ not json');
  await assert.rejects(bootHive(broken), /JSON inválido/);
  await acquireLock(broken, () => undefined); // the failed boot let go: the next start takes the lock at once (#479)
  releaseLock(broken);
  assert.equal(await readFile(join(broken, 'hive.lock'), 'utf8'), `${process.pid}\n`, 'the file stays: only the lock went');
});

test('a hive.lock no process holds is taken over, whatever pid and age it names: a live pid in a file just written included (#466, #479)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const lock = join(home, 'hive.lock');
  await writeFile(lock, '1\n'); // pid 1 exists on every machine and the file is young: the stale check of #466 would have refused it
  const taken = await bootHive(home);
  t.after(() => taken.server.close());
  assert.equal(await readFile(lock, 'utf8'), `${process.pid}\n`);
});

test('bootHive writes a new secret to <home>/hive.secret (0600) on every boot, in hive mode and in setup mode (#467)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const first = await bootHive(home);
  t.after(() => first.server.close()); // a no-op after the close below; closes it when an assertion fails first
  const secret = readDaemonSecret(home);
  assert.notEqual(secret, undefined, '64 hex characters, written after the bind');
  await assertMode(t, join(home, 'hive.secret'), 0o600); // win32: no POSIX mode bits
  await first.server.close();
  releaseLock(home); // what run.ts does on a clean stop, so the same process can boot this home again
  const second = await bootHive(home);
  t.after(() => second.server.close());
  assert.notEqual(readDaemonSecret(home), secret, 'a new boot voids every old copy');

  const { home: empty } = await hiveWithConfig(t, SETUP_MODE); // a file that fails to parse: setup mode, on a free port of its own
  const setup = await bootHive(empty);
  t.after(() => setup.server.close());
  assert.notEqual(readDaemonSecret(empty), undefined);
});

test('bootHive writes hive.secret only after the bind, next to hive.port: until then no client pairs the old port with the new secret (#467)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const first = await bootHive(home);
  t.after(() => first.server.close());
  const oldPort = first.port;
  await first.server.close();
  removeDaemonSecret(home); // what run.ts does on a clean stop, before releaseLock
  releaseLock(home);
  await writeFile(join(home, 'hive.lock'), '0\n'); // hive.lock stays with the first boot's pid (#479): a pid nobody has shows when the next boot took it
  const booting = bootHive(home);
  t.after(async () => (await booting).server.close()); // closed even when an assertion below fails first
  do await tick(); while (readLockPid(home) !== process.pid); // the lock is taken and the boot went on; the bind is still ahead (agent detection)
  assert.equal(existsSync(join(home, 'hive.secret')), false, 'no secret while hive.port still names the old port');
  assert.equal(readDaemonPort(home), oldPort);
  const second = await booting;
  assert.notEqual(readDaemonSecret(home), undefined, 'written once the port is bound');
  assert.equal(readDaemonPort(home), second.port);
});

test('a boot refused by a live lock leaves the running daemon\'s hive.secret; a boot that fails after taking the lock leaves none (#467)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const running = await bootHive(home);
  t.after(() => running.server.close());
  const secret = readDaemonSecret(home);
  await assert.rejects(bootHive(home), { message: `Agent Hive já está em execução nesta home (pid ${process.pid})` });
  assert.equal(readDaemonSecret(home), secret, 'the refused boot never wrote');

  const broken = await tempDir(t, 'boot-');
  await writeFile(join(broken, 'hive.config.json'), '{ not json');
  await assert.rejects(bootHive(broken), /JSON inválido/);
  assert.equal(existsSync(join(broken, 'hive.secret')), false, 'a failed boot leaves no secret');
});

test('bootHive hands the server the secret it wrote: a request with hive.secret\'s value passes, one without it gets 403 (#467)', async (t) => {
  const { home } = await hiveWithConfig(t);
  const hive = await bootHive(home);
  t.after(() => hive.server.close());
  const url = `http://127.0.0.1:${hive.port}/ptys`;
  assert.equal((await fetch(url, { headers: { [SECRET_HEADER]: readDaemonSecret(home) ?? '' } })).status, 200);
  assert.equal((await fetch(url)).status, 403);
});

// #1319: a Windows whose Git for Windows appears while the Hive runs, on any OS
const GIT_SH = 'C:\\Program Files\\Git\\bin\\sh.exe';
function lateGit(): { findShell: FindShell; install(): void } {
  let isInstalled = false;
  const findShell = createFindShell('win32', {
    gitExecPath: () => (isInstalled ? 'C:/Program Files/Git/mingw64/libexec/git-core' : undefined), exists: (path) => path === GIT_SH,
  });
  return { findShell, install: () => { isInstalled = true; } };
}
const localMachineOf = async (home: string, port: number): Promise<{ id?: string; status?: string } | undefined> => {
  const res = await fetch(`http://127.0.0.1:${port}/machines`, { headers: { [SECRET_HEADER]: readDaemonSecret(home) ?? '' } });
  assert.equal(res.status, 200);
  return ((await res.json()) as { machines: { id?: string; status?: string }[] }).machines[0];
};

test('a Windows without Git for Windows boots, activates its config and answers GET /machines, with no shim, shell init or command shim and no error; the first save that finds Git writes them (#1319)', async (t) => {
  const { home } = await hiveWithConfig(t, {
    commandSemaphores: [{ name: 'memory', limit: 1, reservation: '1m' }],
    commands: [{ name: 'test', impls: [{ workspace: null, command: 'pnpm test', semaphore: 'memory' }], menu: true, env: {} }],
  });
  const git = lateGit();
  const hive = await bootHive(home, { findShell: git.findShell, detected: fixedDetected([]) });
  t.after(() => hive.server.close());
  const local = await localMachineOf(home, hive.port);
  assert.deepEqual([local?.id, local?.status], ['local', 'ready']);
  assert.equal(readLockPid(home), process.pid);
  assert.equal(existsSync(join(home, 'hooks.json')), true, 'the config was activated');
  for (const folder of ['bin', 'shell', 'command-shims']) assert.equal(existsSync(join(home, folder)), false, folder);
  assert.deepEqual((await readFile(join(home, 'hive.log'), 'utf8')).split('\n').filter((line) => / ERROR /.test(line)), []);

  git.install();
  const saved = await fetch(`http://127.0.0.1:${hive.port}/settings`, {
    method: 'POST', headers: { [SECRET_HEADER]: readDaemonSecret(home) ?? '', 'content-type': 'application/json', 'x-hive-ui': '1' },
    body: JSON.stringify({ prefix: 'HIVE' }), // the one key a save never takes from the file; the rest is kept
  });
  assert.equal(saved.status, 200, await saved.text());
  for (const file of ['bin/claude', 'bin/codex', 'bin/copilot', 'command-shims/pnpm']) {
    assert.equal(existsSync(join(home, file)), true, file);
    assert.equal(existsSync(join(home, `${file}.cmd`)), process.platform === 'win32', `${file}.cmd`); // the twin is the real platform's
  }
  assert.ok((await readFile(join(home, 'shell', 'pwsh', 'profile.ps1'), 'utf8')).includes(pwshQuote(GIT_SH)));
});

test('a Windows without Git for Windows opens in setup mode too (#1319)', async (t) => {
  const { home } = await hiveWithConfig(t, SETUP_MODE);
  const setup = await bootHive(home, { findShell: lateGit().findShell, detected: fixedDetected([]) });
  t.after(() => setup.server.close());
  assert.equal((await localMachineOf(home, setup.port))?.status, 'ready');
});
