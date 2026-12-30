import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { killTree, STOP_GRACE_MS, stopTree, treeSpawnOptions } from '../src/kill-tree.js';
import type { Exec } from '../src/types.js';
import { NO_HANGUP } from './posix-only.js';
import { childWithGrandchild, gone } from './process-probe.js';

test('on win32 killTree runs taskkill /T /F /PID through the exec, and a failing taskkill never rejects (#637)', async () => {
  const calls: [string, string[]][] = [];
  const exec: Exec = async (file, args) => {
    calls.push([file, args]);
    return { stdout: '' };
  };
  await killTree(4242, 'win32', exec);
  assert.deepEqual(calls, [['taskkill', ['/T', '/F', '/PID', '4242']]]);
  // exit 128: the pid is already gone; any other failure is swallowed too
  const failing: Exec = async () => { throw Object.assign(new Error('Command failed: taskkill'), { code: 128 }); };
  await killTree(4242, 'win32', failing);
});

test('an undefined pid (a spawn that never started) does nothing on any platform (#637)', async () => {
  const exec: Exec = async () => assert.fail('no taskkill for a process that never started');
  await killTree(undefined, 'win32', exec);
  await killTree(undefined, 'darwin', exec);
  await killTree(undefined, 'linux', exec);
  // win32 only: were the guard gone, darwin's -0 would SIGKILL this test's own process group
  for (const pid of [0, -1, 1.5]) await killTree(pid, 'win32', exec);
});

test('treeSpawnOptions: not detached on win32, detached on darwin and linux, a hidden window on all three (#637)', () => {
  assert.deepEqual(treeSpawnOptions('win32'), { detached: false, windowsHide: true });
  assert.deepEqual(treeSpawnOptions('darwin'), { detached: true, windowsHide: true });
  assert.deepEqual(treeSpawnOptions('linux'), { detached: true, windowsHide: true });
});

test('off win32: killTree kills a detached child and the grandchild it started, and a pid already gone does not throw (#637)', { skip: process.platform === 'win32', timeout: 30_000 }, async (t) => {
  const { pid, grandchild } = await childWithGrandchild(t);
  await killTree(pid, process.platform);
  assert.equal(await gone(pid), true, 'the child');
  assert.equal(await gone(grandchild), true, 'the grandchild, through the process group');
  await killTree(pid, process.platform); // ESRCH, swallowed
});

test('on the Windows lane: killTree kills a child and the grandchild it started through taskkill /T, and a pid already gone does not throw (#637)', { skip: process.platform !== 'win32', timeout: 30_000 }, async (t) => {
  const { pid, grandchild } = await childWithGrandchild(t);
  await killTree(pid, process.platform);
  assert.equal(await gone(pid), true, 'the child');
  assert.equal(await gone(grandchild), true, 'the grandchild, through the parent tree');
  await killTree(pid, process.platform); // taskkill exits 128, swallowed
});

// `line` under sh in a group of its own, returned once it printed `ready`: its pid, what it printed, and how long a stop of it took
async function group(t: TestContext, line: string): Promise<{ pid: number; output(): string; stop(): Promise<number> }> {
  const child = spawn('sh', ['-c', line], { stdio: ['ignore', 'pipe', 'ignore'], ...treeSpawnOptions(process.platform) });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) await killTree(child.pid, process.platform); });
  const pid = child.pid ?? assert.fail('the child did not start');
  const stdout = child.stdout ?? assert.fail('no stdout');
  let output = '';
  stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  while (!output.includes('ready')) await once(stdout, 'data');
  const stop = async (): Promise<number> => {
    const from = performance.now();
    await stopTree(pid, process.platform);
    return performance.now() - from;
  };
  return { pid, output: () => output, stop };
}

test('stopTree on win32 is taskkill at once, and a pid killTree refuses does nothing (#971)', async () => {
  const calls: [string, string[]][] = [];
  const exec: Exec = async (file, args) => { calls.push([file, args]); return { stdout: '' }; };
  await stopTree(4242, 'win32', exec);
  assert.deepEqual(calls, [['taskkill', ['/T', '/F', '/PID', '4242']]]);
  for (const pid of [undefined, 0, -1, 1.5]) await stopTree(pid, 'win32', exec);
  await stopTree(undefined, 'linux', exec);
  assert.equal(calls.length, 1);
});

test('stopTree returns well before the grace when the whole group ends on the hangup, and a group already gone is no error (#971)', { skip: NO_HANGUP, timeout: 30_000 }, async (t) => {
  const run = await group(t, 'sleep 300 & echo ready; wait');
  assert.ok(await run.stop() < STOP_GRACE_MS);
  assert.equal(await gone(run.pid), true);
  await stopTree(run.pid, process.platform);
});

test('stopTree lets a child that handles the hangup finish its handler (#971)', { skip: NO_HANGUP, timeout: 30_000 }, async (t) => {
  const run = await group(t, 'trap "sleep 0.5; echo cleaned; exit 0" HUP; echo ready; while :; do sleep 0.1; done');
  assert.ok(await run.stop() < STOP_GRACE_MS);
  assert.equal(await gone(run.pid), true);
  assert.match(run.output(), /cleaned/);
});

test('stopTree kills a child that ignores the hangup, only after the grace (#971)', { skip: NO_HANGUP, timeout: 30_000 }, async (t) => {
  const run = await group(t, 'trap "" HUP; echo ready; while :; do sleep 0.1; done');
  assert.ok(await run.stop() >= STOP_GRACE_MS);
  assert.equal(await gone(run.pid), true);
});
