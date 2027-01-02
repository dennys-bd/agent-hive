import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPorts, linuxPorts, type PidPorts, type Ports, portsByPid } from '../src/health/ports.js';
import type { ProcessRow, ProcessTable } from '../src/health/types.js';
import { fakeProcessIo } from './health-process-io.js';

const NOW = 1_800_000_000_000;
const row = (pid: number, over: Partial<ProcessRow> = {}): ProcessRow =>
  ({ pid, ppid: 1, startKey: `s${pid}`, startedAt: pid, name: 'node', cpuMs: 0, ram: 1, ptyId: 'P', ...over });
const table = (...rows: ProcessRow[]): ProcessTable => ({ at: NOW, cores: 4, ram: 9, rows });
const portsIn = ({ rows }: ProcessTable): (number[] | undefined)[] => rows.map(({ ports }) => ports);

interface Rig { ports: Ports; asked: (readonly number[])[]; clock: { now: number }; next: { found: () => Promise<PidPorts> } }
function rig(found: PidPorts): Rig {
  const asked: (readonly number[])[] = [];
  const clock = { now: NOW };
  const next = { found: async () => found };
  const ports = createPorts(async (pids) => { asked.push(pids); return next.found(); }, () => clock.now);
  return { ports, asked, clock, next };
}

test('the ports of each row\'s process are added to a new table, and a row with none has no key (#980)', async () => {
  const { ports, asked } = rig(new Map([[10, [3000, 8080]], [99, [1]]]));
  const given = table(row(10), row(11));
  assert.deepEqual(await ports.addTo(given), table(row(10, { ports: [3000, 8080] }), row(11)));
  assert.deepEqual(given, table(row(10), row(11)), 'the table given is not changed');
  assert.deepEqual(asked, [[10, 11]]);
});

test('ports are kept for 10 s, and read again at 10 s or when the clock went back (#980)', async () => {
  const { ports, asked, clock, next } = rig(new Map([[10, [3000]]]));
  await ports.addTo(table(row(10)));
  next.found = async () => new Map([[10, [4000]]]);
  clock.now += 9_999;
  assert.deepEqual(portsIn(await ports.addTo(table(row(10)))), [[3000]]);
  assert.equal(asked.length, 1);
  clock.now += 1;
  assert.deepEqual(portsIn(await ports.addTo(table(row(10)))), [[4000]]);
  clock.now -= 60_000;
  await ports.addTo(table(row(10)));
  assert.equal(asked.length, 3);
});

test('a reused pid, with another start, has no port of the process before it (#980)', async () => {
  const { ports, clock } = rig(new Map([[10, [3000]]]));
  await ports.addTo(table(row(10)));
  clock.now += 5_000;
  assert.deepEqual(portsIn(await ports.addTo(table(row(10, { startKey: 'later' })))), [undefined]);
});

test('a table with no rows reads nothing, and does not count as a read (#980)', async () => {
  const { ports, asked } = rig(new Map([[10, [3000]]]));
  assert.deepEqual(await ports.addTo(table()), table());
  assert.deepEqual(asked, []);
  assert.deepEqual(portsIn(await ports.addTo(table(row(10)))), [[3000]]);
});

test('a read that fails leaves the table whole, and is not tried again within 10 s (#980)', async () => {
  const { ports, asked, clock, next } = rig(new Map([[10, [3000]]]));
  await ports.addTo(table(row(10)));
  clock.now += 10_000;
  next.found = () => Promise.reject(new Error('timed out'));
  assert.deepEqual(await ports.addTo(table(row(10))), table(row(10)), 'the old ports are not shown as the ones of now');
  clock.now += 9_999;
  assert.deepEqual(await ports.addTo(table(row(10))), table(row(10)));
  assert.equal(asked.length, 2);
});

test('a call that comes while a read is out waits for it (#980)', async () => {
  const { ports, asked } = rig(new Map([[10, [3000]]]));
  const both = await Promise.all([ports.addTo(table(row(10))), ports.addTo(table(row(10)))]);
  assert.deepEqual(both.map(portsIn), [[[3000]], [[3000]]]);
  assert.equal(asked.length, 1);
});

test('a port is listed once, in order, and a pair that is no pid and port is dropped alone (#980)', () => {
  const pairs = [[10, 8080], [10, 3000], [10, 8080], [11, 65_535], [11, 0], [11, 65_536], [11, Number.NaN], [Number.NaN, 80], [0, 80]] as const;
  assert.deepEqual([...portsByPid(pairs)], [[10, [3000, 8080]], [11, [65_535]]]);
});

const HEADER = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
const TCP = `${HEADER}   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0000000000000000 100 0 0 10 0
   1: 0100007F:1F90 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 112 1 0000000000000000 20 4 30 10 -1
   2: 00000000:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 113 1 0000000000000000 100 0 0 10 0
`;
const TCP6 = `${HEADER}   0: 00000000000000000000000001000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 211 1 0000000000000000 100 0 0 10 0
   1: 00000000000000000000000000000000:1435 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 212 1 0000000000000000 100 0 0 10 0
`;
const LINKS: Record<string, string> = {
  '/proc/10/fd/0': '/dev/null', '/proc/10/fd/3': 'socket:[111]', '/proc/10/fd/4': 'socket:[211]', '/proc/10/fd/5': 'socket:[113]',
  '/proc/11/fd/3': 'socket:[113]', '/proc/11/fd/4': 'socket:[112]', '/proc/11/fd/5': 'pipe:[111]', '/proc/13/fd/3': 'socket:[212]',
};
const FDS: Record<number, string[]> = { 10: ['0', '3', '4', '5'], 11: ['3', '4', '5', '9'], 13: ['3'] }; // 12 cannot be listed
const onLinux = (files: Record<string, string>): Promise<PidPorts> =>
  linuxPorts(fakeProcessIo({ readProc: (path) => files[path], readLink: (path) => LINKS[path], listFds: (pid) => FDS[pid] ?? [] }))([10, 11, 12, 13]);

test('on Linux a listening socket is matched to each process that holds it, on IPv4 and IPv6 (#980)', async () => {
  assert.deepEqual([...await onLinux({ '/proc/net/tcp': TCP, '/proc/net/tcp6': TCP6 })], [[10, [3000, 8080]], [11, [3000]], [13, [5173]]]);
  assert.deepEqual([...await onLinux({ '/proc/net/tcp': TCP })], [[10, [3000, 8080]], [11, [3000]]], 'with no IPv6 there is no tcp6');
});

test('on WSL 1, whose tcp file is empty, there is no port and no fd is read (#980)', async () => {
  const io = (files: Record<string, string>) => fakeProcessIo({ readProc: (path) => files[path], listFds: () => assert.fail('listed') });
  const empty: Record<string, string>[] = [{ '/proc/net/tcp': HEADER, '/proc/net/tcp6': HEADER }, { '/proc/net/tcp': '' }, {}];
  for (const files of empty) assert.deepEqual([...await linuxPorts(io(files))([10])], []);
});
