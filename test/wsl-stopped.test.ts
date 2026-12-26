import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIsStopped, unlessHeld } from '../src/wsl/stopped.js';
import type { WslDeps } from '../src/wsl/wsl-exe.js';
import { FAKE_WSL, runBuffer } from './fake-distro.js';

// A and B installed, A running. `calls`: the args wsl.exe got, without the fake's own path
function wslWith(calls: string[][]): WslDeps {
  const run: WslDeps['run'] = async (file, args, opts) => {
    calls.push(args.slice(1));
    return runBuffer(file, args, opts);
  };
  return { command: [process.execPath, FAKE_WSL], run, env: { ...process.env, FAKE_WSL_DISTROS: 'A,B', FAKE_WSL_RUNNING: 'A' } };
}

test('an installed distro that is not running is stopped; a running or an uninstalled one is not; only the two listings run (#1320)', async () => {
  const calls: string[][] = [];
  const isStopped = createIsStopped({ platform: 'win32', wsl: wslWith(calls) });
  assert.equal(await isStopped('wsl:B'), true);
  assert.deepEqual(calls.map((args) => args.join(' ')).sort(), ['-l --running -q', '-l -q'], 'no call reaches the distro');
  assert.deepEqual([await isStopped('wsl:A'), await isStopped('wsl:C')], [false, false]);
});

test('the local machine, and any id off win32, is never stopped and runs no wsl.exe (#1320)', async () => {
  const calls: string[][] = [];
  assert.equal(await createIsStopped({ platform: 'win32', wsl: wslWith(calls) })('local'), false);
  assert.equal(await createIsStopped({ platform: 'darwin', wsl: wslWith(calls) })('wsl:B'), false);
  assert.deepEqual(calls, []);
});

test('a wsl.exe that is missing reads as nothing stopped, never as a rejection (#1320)', async () => {
  const wsl = { ...wslWith([]), command: ['/no/such/wsl.exe'] };
  assert.equal(await createIsStopped({ platform: 'win32', wsl })('wsl:B'), false);
});

test('a distro whose Node is on its way, or failed, is not stopped, and wsl.exe is not asked (#1314)', async () => {
  const asked: string[] = [];
  const isStopped = unlessHeld(async (id) => { asked.push(id); return true; }, (id) => (id === 'wsl:A' ? 'node_failed' : undefined));
  assert.deepEqual([await isStopped('wsl:A'), await isStopped('wsl:B'), asked], [false, true, ['wsl:B']]);
});
