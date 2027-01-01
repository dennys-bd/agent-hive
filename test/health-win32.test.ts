import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWin32 } from '../src/health/machine-win32.js';
import { fakeIo } from './health-io.js';

test('readWin32 gives the memory Node reads for free, and neither swap nor pressure (#975)', async () => {
  assert.deepEqual(await readWin32(fakeIo()), { memory: { used: 600, total: 1000 } });
});
