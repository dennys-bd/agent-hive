import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { MachineError } from '../src/machine.js';
import type { Exec } from '../src/types.js';
import { STOP_SCRIPT, stopInDistro } from '../src/wsl/distro-stop.js';
import { stopOnWindows } from '../src/win-stop.js';
import { fakeMachine } from './fake-machine.js';
import { NO_SH_SCRIPT, ONLY_LINUX } from './posix-only.js';
import { gone, isAlive } from './process-probe.js';
import { tempDir } from './temp-dir.js';

const realExec: Exec = promisify(execFile);
const SHORT_CAP_MS = 20;

test('the distro is asked once, the pty id an argument of a constant script with no backslash (#971)', async () => {
  const calls: [string, string[]][] = [];
  await stopInDistro({ exec: async (file, args) => { calls.push([file, args]); return { stdout: '' }; } }, 'P1');
  assert.deepEqual(calls, [['sh', ['-c', STOP_SCRIPT, 'sh', 'P1']]]);
  assert.ok(!STOP_SCRIPT.includes('P1') && !STOP_SCRIPT.includes('\\'));
});

test('a distro that never answers is given up at the cap; the script\'s own failure is said in words, any other as it came (#971)', async () => {
  await assert.rejects(stopInDistro({ exec: () => new Promise(() => {}) }, 'P1', SHORT_CAP_MS), { message: `no answer within ${SHORT_CAP_MS} ms` });
  const failing = (err: Error) => ({ exec: async () => { throw err; } });
  await assert.rejects(stopInDistro(failing(new MachineError('Command failed: sh -c found() ...', { code: 1 })), 'P1'), { message: 'some outlived SIGKILL' });
  await assert.rejects(stopInDistro(failing(new MachineError('Command failed: sh -c found() ...', { code: 127 })), 'P1'), { message: 'the stop script failed with 127' });
  await assert.rejects(stopInDistro(failing(new MachineError('the helper is gone')), 'P1'), { message: 'the helper is gone' });
});

test('a grep that cannot search for the processes is told, never read as nothing left (#971)', { skip: NO_SH_SCRIPT }, async (t) => {
  const bin = await tempDir(t, 'no-grep-');
  await writeFile(join(bin, 'grep'), '#!/bin/sh\nexit 2\n', { mode: 0o755 }); // BusyBox's, which has no -z
  const failing: Exec = async (file, args) => {
    const { code } = await new Promise<{ code: unknown }>((resolve) => {
      execFile(file, args, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }, (err) => resolve({ code: err?.code }));
    });
    throw new MachineError('Command failed', { code: typeof code === 'number' ? code : -1 });
  };
  await assert.rejects(stopInDistro({ exec: failing }, randomUUID()), { message: 'it has no GNU grep to find them with' });
  await assert.rejects(stopOnWindows(randomUUID(), failing, '/bin/sh'), { message: /the listing failed/ });
});

const ended = new Set<number>(); // proved gone: their numbers may be another process's by the cleanup

// `line` under sh as the run `ptyId`: the shell's pid and the pids the line prints before `ready`
async function marked(t: TestContext, ptyId: string, line: string): Promise<number[]> {
  const child = spawn('sh', ['-c', line], { env: { ...process.env, HIVE_PTY_ID: ptyId }, stdio: ['ignore', 'pipe', 'ignore'] });
  const pids = [child.pid ?? assert.fail('the child did not start')];
  t.after(() => { for (const pid of pids) if (!ended.has(pid) && isAlive(pid)) process.kill(pid, 'SIGKILL'); });
  for await (const text of createInterface({ input: child.stdout ?? assert.fail('no stdout') })) {
    if (text === 'ready') break;
    pids.push(Number(text));
  }
  return pids;
}

test('on Linux the script ends a run\'s shell, its nohup child and its setsid child, and no process of another run (#971)', { skip: ONLY_LINUX, timeout: 30_000 }, async (t) => {
  const ptyId = randomUUID();
  const mine = await marked(t, ptyId, 'nohup sleep 300 >/dev/null 2>&1 & echo $!; setsid sleep 300 >/dev/null 2>&1 & echo $!; echo ready; wait');
  const other = await marked(t, randomUUID(), 'sleep 300 >/dev/null 2>&1 & echo $!; echo ready; wait');
  assert.deepEqual([mine.length, other.length], [3, 2]);
  const machine = fakeMachine({ exec: realExec });
  await stopInDistro(machine, ptyId);
  for (const pid of mine) {
    assert.equal(await gone(pid), true, String(pid));
    ended.add(pid);
  }
  assert.deepEqual(other.map(isAlive), [true, true]);
  await stopInDistro(machine, ptyId); // nothing left: no failure
});
