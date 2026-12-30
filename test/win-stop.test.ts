import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Exec } from '../src/types.js';
import { LIST_SCRIPT, stopOnWindows } from '../src/win-stop.js';

// An exec that answers each listing in turn, the last one for good, and records the taskkills
function fakeExec(...listings: string[]) {
  const calls: [string, string[]][] = [];
  let listed = 0;
  const exec: Exec = async (file, args) => {
    calls.push([file, args]);
    if (file !== 'sh.exe') return { stdout: '' };
    listed += 1;
    return { stdout: listings[Math.min(listed, listings.length) - 1] ?? '' };
  };
  return { calls, exec };
}
const LIST: [string, string[]] = ['sh.exe', ['-c', LIST_SCRIPT, 'sh', 'P1']];
const kill = (pid: string): [string, string[]] => ['taskkill', ['/T', '/F', '/PID', pid]];

// The real script and taskkill run on the Windows lane, in command-stop.test.ts
test('the run\'s processes are listed by the pty id, an argument of a constant script with no backslash, and each is killed with its tree (#971)', async () => {
  const { calls, exec } = fakeExec('12\n\n\n345\n', '');
  await stopOnWindows('P1', exec, 'sh.exe');
  assert.deepEqual(calls, [LIST, kill('12'), kill('345'), LIST]);
  assert.ok(!LIST_SCRIPT.includes('\\'));
});

test('a process started during a pass is killed in the next, and with nothing listed nothing is killed (#971)', async () => {
  const late = fakeExec('12\n', '13\n', '');
  await stopOnWindows('P1', late.exec, 'sh.exe');
  assert.deepEqual(late.calls, [LIST, kill('12'), LIST, kill('13'), LIST]);
  const none = fakeExec('');
  await stopOnWindows('P1', none.exec, 'sh.exe');
  assert.deepEqual(none.calls, [LIST]);
});

test('a process that outlives every pass rejects, and so does a listing that fails, in words and not with the script (#971)', async () => {
  await assert.rejects(stopOnWindows('P1', fakeExec('12\n').exec, 'sh.exe'), { message: 'some outlived taskkill' });
  const failing: Exec = async () => { throw new Error(`Command failed: sh.exe -c ${LIST_SCRIPT}`); };
  await assert.rejects(stopOnWindows('P1', failing, 'sh.exe'), { message: 'processes of the command may still run: the listing failed' });
});
