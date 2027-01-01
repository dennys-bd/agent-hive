import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWin32, windowsPressure } from '../src/health/machine-win32.js';
import type { MachineIo } from '../src/health/types.js';
import { fakeIo } from './health-io.js';

const MEMORY = { used: 600, total: 1000 };
// An absent figure is undefined here and no key at all on the wire
const read = async (over: Partial<MachineIo> = {}): Promise<unknown> => JSON.parse(JSON.stringify(await readWin32(fakeIo(over))));

test('pressure is high when Windows\' high-memory flag is not set, and normal when it is (#977)', () => {
  assert.equal(windowsPressure(true), 'normal');
  assert.equal(windowsPressure(false), 'high');
});

test('readWin32 gives memory, the sum of the page files as swap, and the pressure (#975, #977)', async () => {
  const pageFiles = () => [{ used: 10, total: 100 }, { used: 5, total: 50 }];
  assert.deepEqual(await read({ highMemory: () => true, pageFiles }), { memory: MEMORY, swap: { used: 15, total: 150 }, pressure: 'normal' });
  assert.deepEqual(await read({ highMemory: () => false, pageFiles: () => [] }), { memory: MEMORY, swap: { used: 0, total: 0 }, pressure: 'high' }, 'no page file is 0 of 0');
});

test('a Windows figure that fails leaves the others whole (#977)', async () => {
  const fail = (): never => { throw new Error('refused'); };
  const whole = { highMemory: () => true, pageFiles: () => [{ used: 10, total: 100 }] };
  assert.deepEqual(await read({ ...whole, highMemory: fail }), { memory: MEMORY, swap: { used: 10, total: 100 } });
  assert.deepEqual(await read({ ...whole, pageFiles: fail }), { memory: MEMORY, pressure: 'normal' });
  assert.deepEqual(await read({ ...whole, totalmem: fail }), { swap: { used: 10, total: 100 }, pressure: 'normal' });
  assert.deepEqual(await read(), { memory: MEMORY }, 'the library does not load');
});
