import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Exec } from '../src/types.js';
import { LIST_SCRIPT, stopOnWindows } from '../src/win-stop.js';

// The real script and taskkill run on the Windows lane, in command-stop.test.ts
test('the run\'s processes are listed by the pty id, an argument of a constant script with no backslash, and each is killed with its tree (#971)', async () => {
  const calls: [string, string[]][] = [];
  const exec: Exec = async (file, args) => { calls.push([file, args]); return { stdout: file === 'sh.exe' ? '12\n\n\n345\n' : '' }; };
  await stopOnWindows('P1', exec, 'sh.exe');
  assert.deepEqual(calls, [
    ['sh.exe', ['-c', LIST_SCRIPT, 'sh', 'P1']],
    ['taskkill', ['/T', '/F', '/PID', '12']],
    ['taskkill', ['/T', '/F', '/PID', '345']],
  ]);
  assert.ok(!LIST_SCRIPT.includes('\\'));
});

test('with nothing listed nothing is killed, and a listing that fails rejects (#971)', async () => {
  const files: string[] = [];
  await stopOnWindows('P1', async (file) => { files.push(file); return { stdout: '' }; }, 'sh.exe');
  assert.deepEqual(files, ['sh.exe']);
  await assert.rejects(stopOnWindows('P1', async () => { throw new Error('no sh'); }, 'sh.exe'), /no sh/);
});
