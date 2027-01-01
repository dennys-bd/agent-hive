import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSysctl, parseVmStat, readDarwin } from '../src/health/machine-darwin.js';
import type { MachineIo } from '../src/health/types.js';
import { fakeIo } from './health-io.js';

// Recorded on macOS 26 (arm64), 2026-12-30
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                3838.
Pages active:                            180279.
Pages inactive:                          173497.
Pages speculative:                         5250.
Pages throttled:                              0.
Pages wired down:                        179468.
Pages purgeable:                              0.
"Translation faults":                1328188932.
Pages copy-on-write:                  105188183.
File-backed pages:                       133867.
Anonymous pages:                         225159.
Pages stored in compressor:             1221048.
Pages occupied by compressor:            464478.
`;
const SMALL_PAGES = `Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages wired down:                           200.
Pages purgeable:                            100.
Anonymous pages:                           1000.
Pages occupied by compressor:               300.
`;
const SWAP_LINE = 'vm.swapusage: total = 3072.00M  used = 2287.50M  free = 784.50M  (encrypted)\n';
const SWAP = { used: 2_398_617_600, total: 3_221_225_472 };
const level = (value: string): string => `kern.memorystatus_vm_pressure_level: ${value}\n${SWAP_LINE}`;
const RAM = 17_179_869_184;

test('parseVmStat: used is the anonymous pages less the purgeable, plus the wired and the compressor\'s, in the page size it names (#975)', () => {
  assert.equal(parseVmStat(VM_STAT), 14_239_416_320);
  assert.equal(parseVmStat(SMALL_PAGES), 5_734_400);
});

test('parseVmStat gives nothing without a row it needs, or for a text cut short (#975)', () => {
  for (const row of ['Pages wired down', 'Pages purgeable', 'Anonymous pages', 'Pages occupied by compressor', 'Mach Virtual']) {
    assert.equal(parseVmStat(VM_STAT.split('\n').filter((line) => !line.startsWith(row)).join('\n')), undefined, row);
  }
  assert.equal(parseVmStat(VM_STAT.slice(0, VM_STAT.lastIndexOf('478.'))), undefined);
});

test('parseSysctl: 1 is normal, warn and critical are high, anything else has no word; swap is read in every case (#975)', () => {
  assert.deepEqual(parseSysctl(level('1')), { pressure: 'normal', swap: SWAP });
  for (const high of ['2', '4']) assert.deepEqual(parseSysctl(level(high)), { pressure: 'high', swap: SWAP }, high);
  for (const unknown of ['3', '0', '', '12']) assert.deepEqual(parseSysctl(level(unknown)), { pressure: undefined, swap: SWAP }, unknown);
  assert.deepEqual(parseSysctl(SWAP_LINE), { pressure: undefined, swap: SWAP });
  assert.deepEqual(parseSysctl(''), { pressure: undefined, swap: undefined });
});

test('readDarwin runs both with an argv, a limit and LC_ALL=C alone: a locale would print 2489,44M (#975)', async () => {
  const calls: unknown[] = [];
  const exec: MachineIo['exec'] = async (file, args, opts) => {
    calls.push([file, args, opts]);
    return { stdout: file.endsWith('sysctl') ? level('2') : VM_STAT };
  };
  assert.deepEqual(await readDarwin(fakeIo({ exec, totalmem: () => RAM })), { pressure: 'high', swap: SWAP, memory: { used: 14_239_416_320, total: RAM } });
  const opts = { env: { LC_ALL: 'C' }, timeout: 5000 };
  assert.deepEqual(calls, [
    ['/usr/sbin/sysctl', ['kern.memorystatus_vm_pressure_level', 'vm.swapusage'], opts],
    ['/usr/bin/vm_stat', [], opts],
  ]);
});

test('a sysctl that exits 1 on an unknown name still gives the swap it printed, and no pressure (#975)', async () => {
  const exec: MachineIo['exec'] = async (file) => {
    if (file.endsWith('sysctl')) throw Object.assign(new Error('Command failed'), { code: 1, stdout: SWAP_LINE });
    return { stdout: VM_STAT };
  };
  const reading = await readDarwin(fakeIo({ exec, totalmem: () => RAM }));
  assert.deepEqual([reading.pressure, reading.swap, reading.memory?.used], [undefined, SWAP, 14_239_416_320]);
});

test('a child that is missing or timed out leaves only its own figures out (#975)', async () => {
  const only = (kept: string, stdout: string): MachineIo['exec'] => async (file) => {
    if (!file.endsWith(kept)) throw new Error('timed out');
    return { stdout };
  };
  assert.deepEqual(await readDarwin(fakeIo({ exec: only('sysctl', level('1')) })), { pressure: 'normal', swap: SWAP, memory: undefined });
  assert.deepEqual(await readDarwin(fakeIo({ exec: only('vm_stat', SMALL_PAGES), totalmem: () => RAM })), { pressure: undefined, swap: undefined, memory: { used: 5_734_400, total: RAM } });
});
