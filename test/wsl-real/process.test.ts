// A long-lived process of the distro through the machine (#1345): the bytes both ways across the real wsl.exe pipe, and what is left in the
// distro after a kill and after the machine closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { hear } from '../hear-child.js';
import { CLOSED_PORT, isRunning, realWsl, within } from './real-wsl.js';

const GONE_MS = 10_000;
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
// a duration no other process of the distro holds, which pgrep -f finds in its command line
const marked = (): string => String(randomInt(700_000, 800_000));

test('cat echoes over 1 MiB of random bytes, equal by hash, and exits with 0 when stdin ends (#1345)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const bytes = randomBytes((3 << 20) + 7);
  const child = machine.process('cat', [], { cwd: await freshDir(), env: {} });
  const heard = hear(child);
  child.stdin.end(bytes);
  await heard.closed;
  assert.equal(sha256(heard.stdout()), sha256(bytes));
  assert.deepEqual(heard.events, [['exit', 0, null], ['close', 0, null]]);
});

test('a kill ends the process inside the distro and reports SIGTERM (#1345)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const duration = marked();
  const child = machine.process('sleep', [duration], { cwd: await freshDir(), env: {} });
  const heard = hear(child);
  await within(GONE_MS, () => isRunning(machine, `sleep ${duration}`), 'the sleep inside the distro');
  child.kill();
  await heard.closed;
  assert.deepEqual(heard.events, [['exit', null, 'SIGTERM'], ['close', null, 'SIGTERM']]);
  assert.equal(await isRunning(machine, `sleep ${duration}`), false);
});

test('closing the machine ends a process that ignores its stdin, and its caller is told (#1345)', async (t) => {
  const wsl = realWsl(t);
  const first = wsl.machine;
  const duration = marked();
  const heard = hear(first.process('sleep', [duration], { cwd: await wsl.freshDir(), env: {} }));
  await within(GONE_MS, () => isRunning(first, `sleep ${duration}`), 'the sleep inside the distro');
  const second = wsl.reopen(() => CLOSED_PORT); // closes the first
  await heard.closed;
  assert.deepEqual(heard.events, [['error', 'machine_unavailable', 'link_closed'], ['close', null, null]]);
  await within(GONE_MS, async () => !(await isRunning(second, `sleep ${duration}`)), 'no sleep left inside the distro');
});
