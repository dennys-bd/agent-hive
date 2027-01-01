import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readProcesses } from '../src/health/read-processes.js';
import type { ProcessIo } from '../src/health/types.js';
import { fakeProcessIo, PROCESS_NOW } from './health-process-io.js';

const PS = `  100     1 Fri Jan  1 13:06:41 2027   10 0:00.10 node
  200   100 Fri Jan  1 13:06:42 2027    1 0:00.00 sh
  201   200 Fri Jan  1 13:06:42 2027   20 0:01.00 claude
  300     1 Fri Jan  1 13:06:42 2027 9000 0:09.00 Safari
`;
const ENVIRONMENTS = `  100 node /w/run.js
  200 /bin/sh -c x
  201 claude PROBE_TOKEN=probe-secret HIVE_PTY_ID=P1
  300 Safari PROBE_TOKEN=probe-secret HIVE_PTY_ID=another-hive
`;
const mac = (over: Partial<ProcessIo> = {}): ProcessIo =>
  fakeProcessIo({ exec: async (_file, args) => ({ stdout: args.includes('-axEww') ? ENVIRONMENTS : PS }), ...over });

test('only the rows of a pty asked about cross, with the Hive\'s total, the cores and the time (#978)', async () => {
  const table = await readProcesses('darwin', mac(), { ptys: [{ id: 'P1', root: 200 }], ended: [] }, 100);
  const startedAt = Date.UTC(2027, 0, 1, 13, 6, 42);
  const startKey = 'Fri Jan  1 13:06:42 2027';
  assert.deepEqual(table, {
    at: PROCESS_NOW, cores: 4, ram: 31 * 1024,
    rows: [
      { pid: 200, ppid: 100, startKey, startedAt, name: 'sh', cpuMs: 0, ram: 1024, ptyId: 'P1' },
      { pid: 201, ppid: 200, startKey, startedAt, name: 'claude', cpuMs: 1000, ram: 20 * 1024, ptyId: 'P1', tag: 'P1' },
    ],
  });
  assert.ok(!JSON.stringify(table).includes('probe-secret') && !JSON.stringify(table).includes('another-hive'));
});

test('with no pty the total is the daemon\'s own tree (#978)', async () => {
  assert.deepEqual(await readProcesses('darwin', mac(), { ptys: [], ended: [] }, 100), { at: PROCESS_NOW, cores: 4, ram: 31 * 1024, rows: [] });
});

test('a failed read is no table, and says nothing of what the error carried (#978)', async () => {
  const failing = mac({ exec: () => Promise.reject(Object.assign(new Error('timed out'), { stdout: ENVIRONMENTS })) });
  assert.equal(await readProcesses('darwin', failing, { ptys: [{ id: 'P1' }], ended: [] }, 100), undefined);
  assert.equal(await readProcesses('darwin', mac({ exec: async () => ({ stdout: '' }) }), { ptys: [], ended: [] }, 100), undefined, 'an empty table is a failed one');
  assert.equal(await readProcesses('aix', mac(), { ptys: [], ended: [] }, 100), undefined);
});
