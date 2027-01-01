import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readMachine } from '../src/health/read-machine.js';
import { fakeIo } from './health-io.js';

const COMMON = { cores: 4, cpuTicks: { busy: 80, total: 400 }, rss: 50, diskFree: 700 };
// The figures that were read: an absent one is undefined here and no key at all on the wire
const read = (reading: object): unknown => JSON.parse(JSON.stringify(reading));

test('readMachine gives the reads every system shares, plus the platform\'s own (#975)', async () => {
  const readText = async (path: string): Promise<string> =>
    path === '/proc/meminfo' ? 'MemTotal: 10 kB\nMemAvailable: 4 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n' : 'some avg10=0.00 avg60=1.50 avg300=0.00 total=1\n';
  assert.deepEqual(read(await readMachine('linux', fakeIo({ readText }))), { ...COMMON, memory: { used: 6144, total: 10_240 }, swap: { used: 0, total: 0 }, stalled: 1.5 });
  const native = { highMemory: () => false, pageFiles: () => [{ used: 1, total: 2 }] };
  assert.deepEqual(read(await readMachine('win32', fakeIo(native))), { ...COMMON, memory: { used: 600, total: 1000 }, swap: { used: 1, total: 2 }, pressure: 'high' });
  assert.deepEqual(read(await readMachine('win32', fakeIo())), { ...COMMON, memory: { used: 600, total: 1000 } }, 'without the native library the rest is whole (#977)');
  const exec = async (file: string): Promise<{ stdout: string }> => ({ stdout: file.endsWith('sysctl') ? 'kern.memorystatus_vm_pressure_level: 4\n' : '' });
  assert.deepEqual(read(await readMachine('darwin', fakeIo({ exec }))), { ...COMMON, pressure: 'high' });
});

test('a platform with no reader gives the shared reads only (#975)', async () => {
  assert.deepEqual(read(await readMachine('freebsd', fakeIo())), COMMON);
});

test('a read that fails leaves its own figure out and never fails the reading (#975)', async () => {
  const fail = (): never => { throw new Error('refused'); };
  const broken = fakeIo({ cpus: fail, rss: fail, diskFree: async () => fail(), totalmem: fail });
  assert.deepEqual(read(await readMachine('win32', broken)), {});
  assert.deepEqual(read(await readMachine('win32', fakeIo({ cpus: () => [] }))), { rss: 50, diskFree: 700, memory: { used: 600, total: 1000 } }, 'no core listed is no figure, not 0 cores');
});

test('only Windows asks the native library (#977)', async () => {
  const asked: string[] = [];
  const io = fakeIo({
    highMemory: () => { asked.push('highMemory'); return true; },
    pageFiles: () => { asked.push('pageFiles'); return []; },
  });
  for (const platform of ['darwin', 'linux', 'freebsd'] as const) await readMachine(platform, io);
  assert.deepEqual(asked, []);
  await readMachine('win32', io);
  assert.deepEqual(asked.sort(), ['highMemory', 'pageFiles']);
});
