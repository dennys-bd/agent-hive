import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mergePath, refreshPath } from '../src/machine-local-path.js';
import type { Exec } from '../src/types.js';
import { fakeLog } from './fakes.js';

const line = (value: string): string => `path:${Buffer.from(value, 'utf8').toString('base64')}\r\n`;
const answering = (stdout: string): Exec => async () => ({ stdout });

test('the registry\'s missing folders are appended, the machine\'s before the user\'s, and nothing moves (#1337)', () => {
  assert.equal(mergePath('C:\\a;C:\\b', ['C:\\m;C:\\a', 'C:\\u']), 'C:\\a;C:\\b;C:\\m;C:\\u');
});

test('a folder already there in another case, in quotes or with a trailing backslash is not repeated; a relative or empty one is skipped (#1337)', () => {
  assert.equal(mergePath('C:\\Apps;"C:\\Program Files\\x"', ['c:\\apps\\;C:\\Program Files\\X;;bin;.', 'C:\\new;C:\\NEW\\']), 'C:\\Apps;"C:\\Program Files\\x";C:\\new');
  assert.equal(mergePath('', ['C:\\m', '']), 'C:\\m');
});

test('refreshPath writes the env\'s own PATH key, whatever its case, and a profile name with accents survives (#1337)', async () => {
  const env: NodeJS.ProcessEnv = { Path: 'C:\\a' };
  const { log, lines } = fakeLog();
  await refreshPath({ platform: 'win32', env, exec: answering(line('C:\\a') + line('C:\\Users\\João\\bin')), log });
  assert.deepEqual([env, lines], [{ Path: 'C:\\a;C:\\Users\\João\\bin' }, []]);
});

test('a registry with no user Path still gives the machine\'s (#1337)', async () => {
  const env: NodeJS.ProcessEnv = { PATH: 'C:\\a' };
  await refreshPath({ platform: 'win32', env, exec: answering(line('C:\\m') + line('')), log: fakeLog().log });
  assert.equal(env.PATH, 'C:\\a;C:\\m');
});

test('a read that fails or is cut leaves the env as it was and logs one line (#1337)', async () => {
  const failing: Exec = async () => { throw new Error('timed out'); };
  for (const exec of [failing, answering(line('C:\\m')), answering('nonsense')]) {
    const env: NodeJS.ProcessEnv = { Path: 'C:\\a' };
    const { log, lines } = fakeLog();
    await refreshPath({ platform: 'win32', env, exec, log });
    assert.deepEqual([env, lines.length], [{ Path: 'C:\\a' }, 1]);
  }
});

test('off win32 nothing runs (#1337)', async () => {
  const env: NodeJS.ProcessEnv = { PATH: '/bin' };
  const exec: Exec = async () => assert.fail('no process off win32');
  for (const platform of ['darwin', 'linux'] as const) await refreshPath({ platform, env, exec, log: fakeLog().log });
  assert.deepEqual(env, { PATH: '/bin' });
});

test('on the Windows lane: the real registry answers the system folder (#1337)', { skip: process.platform !== 'win32' && 'the registry is Windows\' own' }, async () => {
  const env: NodeJS.ProcessEnv = {};
  const { log, lines } = fakeLog();
  await refreshPath({ platform: 'win32', env, exec: promisify(execFile), log });
  assert.deepEqual(lines, []);
  assert.match(env.PATH ?? '', /system32/i);
});
