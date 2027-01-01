import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDarwinNetstat, parseLsof, parseWin32Netstat, PORTS_TIMEOUT_MS, portsOn } from '../src/health/ports-commands.js';
import type { PidPorts } from '../src/health/ports.js';
import type { ProcessIo } from '../src/health/types.js';
import { fakeProcessIo } from './health-process-io.js';

// macOS 26.2's own output. A process's name may hold spaces, and is empty once the process ended; a long IPv6 address is cut, its port never
const NETSTAT = `Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)          rxbytes      txbytes  rhiwat  shiwat          process:pid    state  options           gencnt    flags   flags1 usecnt rtncnt fltrs
tcp4       0      0  127.0.0.1.56725        127.0.0.1.56724        ESTABLISHED         5242            0  405760  146988             node:4398   00102 00000104 0000000000691e56 00000081 01000800      2      0 000000
tcp4       0      0  127.0.0.1.56724        *.*                    LISTEN                 0            0  131072  131072             node:4398   00100 00000106 0000000000691e54 00000001 00000800      1      0 000000
tcp6       0      0  *.3000                 *.*                    LISTEN                 0            0  131072  131072             node:4398   00100 00000006 000000000000107d 00000001 00000800      1      0 000000
tcp4       0      0  *.3000                 *.*                    LISTEN                 0            0  131072  131072             node:4398   00100 00000006 000000000000107c 00000001 00000800      1      0 000000
tcp6       0      0  ::1.7679               *.*                    LISTEN                 0            0  131072  131072     Google Drive:875    00100 00000006 000000000000197c 00000001 00000800      1      0 000000
tcp6       0      0  fe80::1069:7d9:6.45983 *.*                    LISTEN                 0            0  131072  131072           Python:3526   00000 00000006 0000000000691f00 00000001 00000800      1      0 000000
tcp4       0      0  127.0.0.1.45981        *.*                    LISTEN                 0            0  131072  131072                 :3527   00000 00000006 0000000000691f01 00000001 00000800      1      0 000000
`;
const OTHER_COLUMNS = NETSTAT.replace('process:pid', '        pid');
const LSOF = 'p4398\nf21\nPTCP\nn127.0.0.1:56724\nf22\nPTCP\nn*:3000\nf23\nPTCP\nn*:3000\np875\nf10\nPTCP\nn[::1]:7679\n';
const list = (ports: PidPorts | undefined): [number, readonly number[]][] => [...(ports ?? assert.fail('not read'))];

test('on macOS the pid is under process:pid, counted from the end of the header, whatever the name holds (#980)', () => {
  assert.deepEqual(list(parseDarwinNetstat(NETSTAT)), [[4398, [3000, 56_724]], [875, [7679]], [3526, [45_983]], [3527, [45_981]]]);
});

test('a header with no process:pid, and no header at all, are not read (#980)', () => {
  assert.equal(parseDarwinNetstat(OTHER_COLUMNS), undefined);
  assert.equal(parseDarwinNetstat(''), undefined);
});

test('lsof names a process once and then each address it listens on (#980)', () => {
  assert.deepEqual(list(parseLsof(LSOF)), [[4398, [3000, 56_724]], [875, [7679]]]);
  assert.deepEqual(list(parseLsof('')), []);
});

function mac(netstat: () => Promise<{ stdout: string }>, lsof = async () => ({ stdout: LSOF })): { io: ProcessIo; ran: unknown[] } {
  const ran: unknown[] = [];
  const exec: ProcessIo['exec'] = (file, args, { timeout }) => {
    ran.push([file, args, timeout]);
    return file.endsWith('lsof') ? lsof() : netstat();
  };
  return { io: fakeProcessIo({ exec }), ran };
}
const NETSTAT_RUN = ['/usr/sbin/netstat', ['-anv', '-p', 'tcp'], PORTS_TIMEOUT_MS];
const LSOF_RUN = ['/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-FpPn'], PORTS_TIMEOUT_MS];

test('lsof runs only when netstat has no such column, or fails (#980)', async () => {
  const whole = mac(async () => ({ stdout: NETSTAT }));
  assert.deepEqual((await portsOn('darwin', whole.io)([])).get(875), [7679]);
  assert.deepEqual(whole.ran, [NETSTAT_RUN]);
  for (const netstat of [async () => ({ stdout: OTHER_COLUMNS }), () => Promise.reject(new Error('timed out'))]) {
    const { io, ran } = mac(netstat);
    assert.deepEqual(list(await portsOn('darwin', io)([])), [[4398, [3000, 56_724]], [875, [7679]]]);
    assert.deepEqual(ran, [NETSTAT_RUN, LSOF_RUN]);
  }
});

const windows = (listening: string, established: string): string => `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:3000           0.0.0.0:0              ${listening}       4398
  TCP    127.0.0.1:5173         0.0.0.0:0              ${listening}       4398
  TCP    127.0.0.1:50112        127.0.0.1:5173         ${established}     4398
  TCP    192.168.1.5:50113      203.0.113.7:443        TIME_WAIT       0
  TCP    [::]:3000              [::]:0                 ${listening}       4398
  TCP    [::1]:8080             [::]:0                 ${listening}       875
  UDP    0.0.0.0:5353           *:*                                    875
  UDP    [::]:5353              *:*                                    875
`.replaceAll('\n', '\r\n');

test('on Windows a listener is known by its foreign address, in any language, and UDP is left out (#980)', () => {
  const ports: [number, readonly number[]][] = [[4398, [3000, 5173]], [875, [8080]]];
  assert.deepEqual(list(parseWin32Netstat(windows('LISTENING', 'ESTABLISHED'))), ports);
  assert.deepEqual(list(parseWin32Netstat(windows('ABH\uFFFDREN', 'HERGESTELLT'))), ports, 'its code page is not UTF-8');
  assert.deepEqual(list(parseWin32Netstat(windows('EN ESCUCHA', 'ESTABLECIDO'))), ports, 'a state of two words');
});

test('on Windows netstat runs by its full path; a system with no reader has no port (#980)', async () => {
  const ran: string[] = [];
  const io = fakeProcessIo({ exec: async (file, args) => { ran.push(file, ...args); return { stdout: windows('LISTENING', 'ESTABLISHED') }; } });
  assert.deepEqual((await portsOn('win32', io)([])).get(875), [8080]);
  assert.match(ran[0], /^[A-Za-z]:\\.*\\System32\\netstat\.exe$/);
  assert.deepEqual(ran.slice(1), ['-ano']);
  assert.deepEqual(list(await portsOn('aix', fakeProcessIo())([10])), []);
});

test('on Linux the ports come from /proc, with no command (#980)', async () => {
  const tcp = '   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0 100 0 0 10 0\n';
  const io = fakeProcessIo({ exec: () => assert.fail('ran'), readProc: (path) => (path === '/proc/net/tcp' ? tcp : undefined), listFds: () => ['3'], readLink: () => 'socket:[111]' });
  assert.deepEqual(list(await portsOn('linux', io)([10])), [[10, [8080]]]);
});
