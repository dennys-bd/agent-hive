import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDarwinProcesses, readLinuxProcesses } from '../src/health/processes-posix.js';
import type { ProcessIo } from '../src/health/types.js';
import { fakeProcessIo, PROCESS_NOW } from './health-process-io.js';

const KB = 1024;
const START = Date.UTC(2027, 0, 1, 13, 6, 41);

// The columns as macOS 26 prints them
const PS = `    1     0 Fri Jan  1 13:06:41 2027      9000   1:02:03.45 launchd          /sbin/launchd
  501     1 Fri Jan  1 13:06:41 2027      4032   0:01.07 zsh              -zsh
  502   501 Fri Jan  1 13:06:42 2027    223056   4:48.24 node             node
  503   502 Fri Jan  1 13:06:42 2027      1000   0:00.00 Some App         /Applications/Some App.app/Contents/MacOS/Some App
  504   502 Fri Jan  1 13:06:42 2027      1000   0:00.00 node             npm run deploy probe-secret
`;
const ENVIRONMENTS = `    1 /sbin/launchd
  501 -zsh -c HIVE_PTY_ID=unasked
  502 node /w/node_modules/vitest/vitest.mjs run NOTE=a\\012HIVE_PTY_ID=fake PROBE_TOKEN=probe-secret HIVE_PTY_ID=P1 LAST=x
  503 /Applications/Some App.app/Contents/MacOS/Some App HIVE_PTY_ID=other
  504 npm run deploy probe-secret
`;
const psIo = (calls: unknown[] = []): ProcessIo => fakeProcessIo({
  exec: async (file, args, opts) => {
    calls.push([file, args, opts]);
    return { stdout: args.includes('-axEww') ? ENVIRONMENTS : PS };
  },
});

test('macOS: two ps joined by pid give start, cpu time, ram, name, script and the tag asked about (#978)', async () => {
  const calls: unknown[] = [];
  const rows = await readDarwinProcesses(psIo(calls), new Set(['P1']));
  assert.deepEqual(rows[2], {
    pid: 502, ppid: 501, startKey: 'Fri Jan  1 13:06:42 2027', startedAt: START + 1000, name: 'node', script: 'vitest', cpuMs: 288_240, ram: 223_056 * KB, tag: 'P1',
  });
  assert.deepEqual(rows.map(({ name, cpuMs, tag }) => [name, cpuMs, tag]), [
    ['launchd', 3_723_450, undefined], ['zsh', 1070, undefined], ['node', 288_240, 'P1'], ['Some App', 0, undefined], ['node', 0, undefined],
  ]);
  assert.ok(!JSON.stringify(rows).includes('probe-secret'));
  const opts = { env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000, maxBuffer: 64 * KB * KB };
  assert.deepEqual(calls, [
    ['/bin/ps', ['-axo', 'pid=,ppid=,lstart=,rss=,time=,ucomm=,comm='], opts],
    ['/bin/ps', ['-axEww', '-o', 'pid=,command='], opts],
  ]);
});

test('macOS: an interpreter with no script never takes a name from its environment (#978)', async () => {
  const io = fakeProcessIo({
    exec: async (_file, args) => ({ stdout: args.includes('-axEww') ? '502 node npm_config_//host/:_authToken=x HOME=/Users/someone\n' : '502 1 Fri Jan  1 13:06:42 2027 10 0:00.00 node             node\n' }),
  });
  assert.equal((await readDarwinProcesses(io, new Set()))[0]?.script, undefined);
});

test('macOS: a program whose path assigns does not turn its environment into arguments (#978)', async () => {
  const io = fakeProcessIo({
    exec: async (_file, args) => ({ stdout: args.includes('-axEww') ? '502 /opt/a=b/node HOME=/Users/someone\n' : '502 1 Fri Jan  1 13:06:42 2027 10 0:00.00 /opt/a=b/node\n' }),
  });
  assert.equal((await readDarwinProcesses(io, new Set()))[0]?.script, undefined);
});

// A name may hold `)`, and a title's words past the first may be arguments. Field 22, the start, is 360000 ticks: an hour after the boot, and the machine is up for two
const stat = (pid: number, comm: string, ppid: number): string => `${pid} (${comm}) S ${ppid} 1 1 0 -1 4194560 1 0 0 0 150 50 0 0 20 0 1 0 360000 1000 200 1844674407`;
const PROC: Record<string, string> = {
  '/proc/uptime': '7200.00 9000.00\n',
  '/proc/10/stat': stat(10, 'a) (b', 1), '/proc/10/status': 'Name:\ta\nVmRSS:\t    2048 kB\n', '/proc/10/environ': 'PROBE_TOKEN=probe-secret\0HIVE_PTY_ID=P1\0X=1\0',
  '/proc/11/stat': stat(11, 'MainThread', 10), '/proc/11/status': 'VmRSS:\t 10 kB\n', '/proc/11/cmdline': '/usr/bin/node\0/w/app.js\0--token\0probe-secret\0',
  '/proc/12/stat': stat(12, 'npm run x/SECRET', 2), '/proc/12/status': 'Name:\tkthread\n', '/proc/12/environ': '',
  '/proc/14/stat': stat(14, 'sh', 1), '/proc/14/status': 'VmRSS:\t 1 kB\n', '/proc/14/environ': 'HIVE_PTY_ID=\0',
};
const LINKS: Record<string, string> = { '/proc/11/exe': '/usr/bin/node' };

test('Linux: /proc gives the same, an unreadable environ is no tag and a process gone meanwhile is skipped (#978)', async () => {
  const io = fakeProcessIo({ listProc: () => ['10', '11', '12', '13', '14'], readProc: (path) => PROC[path], readLink: (path) => LINKS[path] });
  const rows = await readLinuxProcesses(io, new Set(['P1']));
  const at = { startKey: '360000', startedAt: PROCESS_NOW - 3_600_000, cpuMs: 2000 };
  assert.deepEqual(rows, [
    { pid: 10, ppid: 1, ...at, name: 'a)', script: undefined, ram: 2048 * KB, tag: 'P1' },
    { pid: 11, ppid: 10, ...at, name: 'node', script: 'app', ram: 10 * KB, tag: undefined },
    { pid: 12, ppid: 2, ...at, name: 'npm', script: undefined, ram: 0, tag: undefined },
    { pid: 14, ppid: 1, ...at, name: 'sh', script: undefined, ram: KB, tag: undefined },
  ]);
  assert.ok(!JSON.stringify(rows).includes('probe-secret'));
});

test('macOS: an interpreter under a path with a space still gives its script (#978)', async () => {
  const node = '/Library/Application Support/Hive/node';
  const io = fakeProcessIo({
    exec: async (_file, args) => ({ stdout: args.includes('-axEww') ? `502 ${node} /w/app.js HOME=/h\n` : `502 1 Fri Jan  1 13:06:42 2027 10 0:00.00 node             ${node}\n` }),
  });
  const [row] = await readDarwinProcesses(io, new Set());
  assert.deepEqual([row?.name, row?.script], ['node', 'app']);
});

test('a title a program gave itself is neither its name nor its script (#978)', async () => {
  for (const title of ['/opt/x/worker --key ab/PROBE', '/opt/x/worker ab/PROBE', 'worker ab/PROBE', 'ab/PROBE']) {
    const mac = fakeProcessIo({ exec: async (_file, args) => ({ stdout: args.includes('-axEww') ? `502 ${title}\n` : `502 1 Fri Jan  1 13:06:42 2027 10 0:00.00 node             ${title}\n` }) });
    const files: Record<string, string> = { ...PROC, '/proc/11/cmdline': `${title}\0\0` };
    const linux = fakeProcessIo({ listProc: () => ['11'], readProc: (path) => files[path], readLink: () => '/usr/bin/node (deleted)' });
    for (const [row] of [await readDarwinProcesses(mac, new Set()), await readLinuxProcesses(linux, new Set())]) {
      assert.deepEqual([row?.name, row?.script], ['node', undefined], title);
    }
  }
});

test('Linux: a title kept as the kernel\'s name leaves only its program (#978)', async () => {
  const files: Record<string, string> = { ...PROC, '/proc/10/stat': stat(10, '/opt/x ab/PROBE', 1) };
  const [row] = await readLinuxProcesses(fakeProcessIo({ listProc: () => ['10'], readProc: (path) => files[path] }), new Set());
  assert.equal(row?.name, 'x');
});

test('a system that does not read rejects (#978)', async () => {
  await assert.rejects(readDarwinProcesses(fakeProcessIo(), new Set()));
  await assert.rejects(readLinuxProcesses(fakeProcessIo(), new Set()));
});
