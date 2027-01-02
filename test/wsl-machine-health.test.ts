// A distro's health on its machine (#979): the one member that never waits for a helper, since a sample must not wake a distro.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import type { DistroReading } from '../src/health/types.js';
import { SPAWN_LINE } from '../src/wsl/helper-link.js';
import { type Rig, rig, spawnedWith } from './wsl-machine-rig.js';
import type { WslMachine } from '../src/wsl/wsl-machine.js';

const exitOf = (child: ChildProcess | undefined): Promise<void> =>
  child === undefined || child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', () => resolve()));

test('health() reads over the open link alone: with none, and with an ended one, it answers undefined and starts nothing (#979)', async (t) => {
  const r: Rig & { machine: WslMachine } = await rig(t);
  const ask = async (): Promise<DistroReading | undefined> => r.machine.health?.(undefined, { signal: AbortSignal.timeout(10_000) });
  assert.ok(r.machine.health !== undefined);
  assert.equal(await ask(), undefined);
  assert.deepEqual([r.children.length, r.argv.length], [0, 0], 'no wsl.exe ran: one would wake the distro');
  await r.machine.fs.stat(r.home);
  assert.ok((await ask()) !== undefined, 'the helper answered');
  const helper = spawnedWith(r, SPAWN_LINE)[0];
  helper?.kill();
  await exitOf(helper);
  const ran = r.argv.length;
  assert.equal(await ask(), undefined, 'the link ended with its helper');
  assert.equal(r.argv.length, ran, 'and no other was started');
  await r.machine.fs.stat(r.home);
  assert.ok((await ask()) !== undefined, 'the next call started one, and health reads over it');
  r.machine.close();
  assert.equal(await ask(), undefined);
});

test('endProcess() uses the open link alone too: with none it answers undefined and starts nothing (#981)', async (t) => {
  const r = await rig(t);
  const end = async () => r.machine.endProcess?.({ pid: 2_000_000_000, startKey: '1', ptyId: 'E1', bootId: 'another-boot' }, { ptyIds: [], endedIds: ['E1'] }, { signal: AbortSignal.timeout(10_000) });
  assert.ok(r.machine.endProcess !== undefined);
  assert.equal(await end(), undefined);
  assert.deepEqual([r.children.length, r.argv.length], [0, 0], 'no wsl.exe ran');
  await r.machine.fs.stat(r.home);
  assert.equal(await end(), process.platform === 'linux' ? 'gone' : 'failed', 'the helper answered: only Linux has the /proc it reads');
});
