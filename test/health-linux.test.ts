import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linuxPressure, parseMeminfo, parsePsi, readLinux } from '../src/health/machine-linux.js';
import type { MachineIo } from '../src/health/types.js';
import { fakeIo } from './health-io.js';

const KB = 1024;
const MEMINFO = `MemTotal:       16373452 kB
MemFree:          812340 kB
MemAvailable:   11234560 kB
Buffers:          204800 kB
Cached:          9876543 kB
SwapCached:            0 kB
SwapTotal:       4194300 kB
SwapFree:        4000000 kB
`;
const PSI = `some avg10=55.10 avg60=12.34 avg300=3.21 total=123456
full avg10=44.00 avg60=9.87 avg300=1.00 total=65432
`;
const MEMORY = { used: (16_373_452 - 11_234_560) * KB, total: 16_373_452 * KB };
const SWAP = { used: 194_300 * KB, total: 4_194_300 * KB };
const without = (row: string): string => MEMINFO.split('\n').filter((line) => !line.startsWith(row)).join('\n');
const reads = (files: Record<string, string>): MachineIo['readText'] => async (path) => {
  const text = files[path];
  if (text === undefined) throw new Error(`ENOENT: ${path}`);
  return text;
};

test('parseMeminfo: memory used is what MemAvailable leaves, never MemFree (#975)', () => {
  assert.deepEqual(parseMeminfo(MEMINFO), { memory: MEMORY, swap: SWAP });
  assert.deepEqual(parseMeminfo(without('MemAvailable')), { memory: undefined, swap: SWAP });
  assert.deepEqual(parseMeminfo(without('SwapFree')), { memory: MEMORY, swap: undefined });
});

test('MemFree stands for a missing MemAvailable only where it is allowed: a distro on WSL 1, never a Linux host (#979)', async () => {
  const wsl1 = without('MemAvailable');
  assert.deepEqual(parseMeminfo(wsl1, true).memory, { used: (16_373_452 - 812_340) * KB, total: 16_373_452 * KB });
  assert.deepEqual(parseMeminfo(MEMINFO, true).memory, MEMORY, 'MemAvailable wins where the kernel has it');
  assert.equal((await readLinux(fakeIo({ readText: reads({ '/proc/meminfo': wsl1 }) }))).memory, undefined);
});

test('parseMeminfo: a machine with no swap has 0 of 0, not an unknown one (#975)', () => {
  assert.deepEqual(parseMeminfo('SwapTotal:             0 kB\nSwapFree:              0 kB\n').swap, { used: 0, total: 0 });
});

test('parsePsi reads the 60 s average of the some line (#975)', () => {
  assert.equal(parsePsi(PSI), 12.34);
  assert.equal(parsePsi('full avg10=44.00 avg60=9.87 avg300=1.00 total=65432\n'), undefined);
  assert.equal(parsePsi(''), undefined);
});

test('linuxPressure: high from the limit on, and no word without a figure (#975)', () => {
  assert.deepEqual([linuxPressure(0, 10), linuxPressure(9.99, 10), linuxPressure(10, 10), linuxPressure(undefined, 10)], ['normal', 'normal', 'high', undefined]);
});

test('readLinux reads the two files, and a kernel with no PSI leaves only the stall figure out (#975)', async () => {
  const both = reads({ '/proc/meminfo': MEMINFO, '/proc/pressure/memory': PSI });
  assert.deepEqual(await readLinux(fakeIo({ readText: both })), { memory: MEMORY, swap: SWAP, stalled: 12.34 });
  assert.deepEqual(await readLinux(fakeIo({ readText: reads({ '/proc/meminfo': MEMINFO }) })), { memory: MEMORY, swap: SWAP, stalled: undefined });
  assert.deepEqual(await readLinux(fakeIo()), { memory: undefined, swap: undefined, stalled: undefined });
});
