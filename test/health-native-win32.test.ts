import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { highMemory, pageFiles } from '../src/health/native-win32.js';
import { ONLY_WIN32_X64 } from './posix-only.js';

// dist/test/ is two levels under the repository
const LIBRARY = new URL('../../node_modules/@koromix/koffi-win32-x64', import.meta.url);
const isInstalled = ONLY_WIN32_X64 === false;

test('the native library is installed on Windows x64 and nowhere else (#977)', () => {
  assert.equal(existsSync(LIBRARY), isInstalled);
});

test('without the library each read throws, every time it is asked (#977)', { skip: isInstalled && 'the library is installed here' }, () => {
  for (const read of [highMemory, pageFiles, highMemory, pageFiles]) assert.throws(read, /koffi-win32-x64/);
});

test('the library reads this machine: the high-memory flag and the page files, in bytes (#977)', { skip: ONLY_WIN32_X64 }, () => {
  assert.equal(typeof highMemory(), 'boolean');
  for (const { used, total } of pageFiles()) {
    assert.ok(Number.isSafeInteger(used) && Number.isSafeInteger(total), `bytes: ${used} of ${total}`);
    assert.ok(total > 0 && used >= 0 && used <= total, `${used} of ${total}`);
  }
});
