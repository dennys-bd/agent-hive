import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endInDistro, readDistro } from '../src/health/distro-reader.js';
import { createPorts, linuxPorts } from '../src/health/ports.js';
import type { DistroReading, ProcIo } from '../src/health/types.js';
import type { AskedPtys, MachineInfo } from '../src/machine.js';
import { helperMachine } from '../src/wsl/helper-main.js';
import { fakeProcessIo, PROCESS_NOW } from './health-process-io.js';

const KB = 1024;
const HELPER = 20;
const BOOT_ID = '/proc/sys/kernel/random/boot_id';
// Field 22, the start, is 360000 ticks: an hour after the boot, and the distro is up for two
const stat = (pid: number, comm: string, ppid: number): string => `${pid} (${comm}) S ${ppid} 1 1 0 -1 4194560 1 0 0 0 150 50 0 0 20 0 1 0 360000 1000 200 1844674407`;
const proc = (pid: number, comm: string, ppid: number, environ: string): Record<string, string> =>
  ({ [`/proc/${pid}/stat`]: stat(pid, comm, ppid), [`/proc/${pid}/status`]: 'VmRSS:\t 10 kB\n', [`/proc/${pid}/environ`]: environ });
const WSL2: Record<string, string> = {
  '/proc/meminfo': 'MemTotal:  16000 kB\nMemFree:  1000 kB\nMemAvailable:  9000 kB\n',
  '/proc/pressure/memory': 'some avg10=0.00 avg60=12.34 avg300=0.00 total=1\nfull avg10=0.00 avg60=1.00 avg300=0.00 total=1\n',
  [BOOT_ID]: 'boot-1\n', '/proc/uptime': '7200.00 9000.00\n',
  ...proc(10, 'sh', 1, 'HIVE_PTY_ID=P1\0'), ...proc(11, 'claude', 10, 'PROBE_TOKEN=probe-secret\0HIVE_PTY_ID=P1\0'),
  ...proc(HELPER, 'node', 1, 'PROBE_TOKEN=probe-secret\0'), ...proc(21, 'tsserver', HELPER, ''),
  ...proc(30, 'node', 1, 'PROBE_TOKEN=probe-secret\0HIVE_PTY_ID=another-hive\0'),
};
const without = (...paths: string[]): Record<string, string> => Object.fromEntries(Object.entries(WSL2).filter(([path]) => !paths.includes(path)));
const distro = (files: Record<string, string>, over: Partial<ProcIo> = {}): ProcIo =>
  fakeProcessIo({ listProc: () => ['10', '11', String(HELPER), '21', '30'], readProc: (path) => files[path], ...over });
const MEMORY = { used: 7000 * KB, total: 16_000 * KB };
const asking = (...ptyIds: string[]): AskedPtys => ({ ptyIds, endedIds: [] });
const read = (io: ProcIo, asked: AskedPtys | undefined): Promise<DistroReading> => readDistro(io, asked, HELPER, createPorts(linuxPorts(io), io.now));

test('on WSL 2: memory, the PSI figure, and the rows of the ptys asked about with the boot id; no token leaves (#979)', async () => {
  const reading = await read(distro(WSL2), asking('P1'));
  const common = { startKey: '360000', startedAt: PROCESS_NOW - 3_600_000, cpuMs: 2000, ram: 10 * KB, ptyId: 'P1', tag: 'P1' };
  assert.deepEqual(reading, {
    memory: MEMORY, stalled: 12.34, bootId: 'boot-1',
    // the ptys' processes, the helper and what it started; never another Hive's
    table: { at: PROCESS_NOW, cores: 4, ram: 40 * KB, bootId: 'boot-1', rows: [{ pid: 10, ppid: 1, name: 'sh', ...common }, { pid: 11, ppid: 10, name: 'claude', ...common }] },
  });
  assert.doesNotMatch(JSON.stringify(reading), /probe-secret|another-hive/);
});

test('on WSL 1 the memory is from MemFree, and there is no PSI figure (#979)', async () => {
  const files = { ...without('/proc/pressure/memory'), '/proc/meminfo': 'MemTotal:  16000 kB\nMemFree:  1000 kB\n' };
  assert.deepEqual(await read(distro(files), undefined), { memory: { used: 15_000 * KB, total: 16_000 * KB }, bootId: 'boot-1' });
});

test('with no ids /proc is not listed and there is no table; with none to look for there is an empty one (#979)', async () => {
  const io = distro(WSL2, { listProc: () => assert.fail('listed') });
  assert.deepEqual(await read(io, undefined), { memory: MEMORY, stalled: 12.34, bootId: 'boot-1' });
  assert.deepEqual((await read(distro(WSL2), asking())).table?.rows, []);
});

test('a boot id or a table that cannot be read leaves out the table alone, and a memory file only its own figure (#979)', async () => {
  const figures = { memory: MEMORY, stalled: 12.34 };
  assert.deepEqual(await read(distro(without(BOOT_ID)), asking('P1')), figures);
  assert.deepEqual(await read(distro(without('/proc/uptime')), asking('P1')), { ...figures, bootId: 'boot-1' });
  assert.deepEqual(await read(distro(WSL2, { listProc: () => { throw new Error('EACCES'); } }), asking('P1')), { ...figures, bootId: 'boot-1' });
  assert.deepEqual(await read(distro(without('/proc/meminfo')), undefined), { stalled: 12.34, bootId: 'boot-1' });
});

const TCP = '   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0000000000000000 100 0 0 10 0\n';
const holding = (files: Record<string, string>): ProcIo =>
  distro(files, { listFds: (pid) => (pid === 11 ? ['3'] : []), readLink: (path) => (path === '/proc/11/fd/3' ? 'socket:[111]' : undefined) });

test('on WSL 2 a row has the port its process listens on; on WSL 1, whose tcp file is empty, none has (#980)', async () => {
  const portsIn = async (files: Record<string, string>) => (await read(holding(files), asking('P1'))).table?.rows.map(({ pid, ports }) => [pid, ports]);
  assert.deepEqual(await portsIn({ ...WSL2, '/proc/net/tcp': TCP }), [[10, undefined], [11, [8080]]]);
  assert.deepEqual(await portsIn({ ...WSL2, '/proc/net/tcp': '' }), [[10, undefined], [11, undefined]]);
});

test('without ids no port is read (#980)', async () => {
  const io = distro(WSL2, { readProc: (path) => (path.startsWith('/proc/net') ? assert.fail('read') : WSL2[path]), listFds: () => assert.fail('listed') });
  assert.deepEqual(await read(io, undefined), { memory: MEMORY, stalled: 12.34, bootId: 'boot-1' });
});

const INFO: MachineInfo = { platform: 'linux', arch: 'x64', homedir: '/home/u', tmpdir: '/tmp', path: '/usr/bin', shell: '/bin/sh', agents: [] };

test('the helper\'s machine answers from its own /proc, and an empty reading where there is none (#979)', async () => {
  const reading = await helperMachine(INFO).health?.(undefined, { signal: new AbortController().signal });
  assert.ok(reading !== undefined);
  assert.deepEqual([reading.memory !== undefined, reading.bootId !== undefined, reading.table], [process.platform === 'linux', process.platform === 'linux', undefined]);
});

test('the ended ids find what their ptys left, beside the live ones (#981)', async () => {
  const reading = await read(distro(WSL2), { ptyIds: ['P1'], endedIds: ['another-hive'] });
  assert.deepEqual(reading.table?.rows.map(({ pid, ptyId, tag }) => [pid, ptyId, tag]), [[10, 'P1', 'P1'], [11, 'P1', 'P1'], [30, 'another-hive', 'another-hive']]);
});

test('an end in the distro reads its own table: the exact process of an ended pty alone is signalled, and nothing once the caller gave up (#981)', async () => {
  const sent: unknown[] = [];
  const end = {
    sleep: async () => undefined,
    signal: (pid: number, name: NodeJS.Signals | 0) => {
      if (name === 0) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      sent.push([pid, name]);
    },
  };
  const target = { pid: 30, startKey: '360000', ptyId: 'another-hive', bootId: 'boot-1' };
  const asked = { ptyIds: ['P1'], endedIds: ['another-hive'] };
  const ask = (over: Partial<typeof target> = {}, signal = new AbortController().signal, io = distro(WSL2)) => endInDistro(io, { ...target, ...over }, asked, { helperPid: HELPER, signal, end });
  assert.equal(await ask({ bootId: 'boot-0' }), 'gone');
  assert.equal(await ask({ pid: 11, ptyId: 'another-hive' }), 'unproven', 'a live pty has it');
  assert.equal(await ask({ pid: HELPER }), 'gone', 'the helper is in no list');
  assert.equal(await ask({}, undefined, distro(without(BOOT_ID))), 'failed');
  assert.equal(await ask({}, AbortSignal.abort()), 'failed');
  assert.deepEqual(sent, []);
  assert.deepEqual([await ask(), sent], ['ended', [[30, 'SIGTERM']]]);
});
