// A distro's health over the mux (#979): one request, and an answer checked field by field at the boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DistroReading, ProcessRow, ProcessTable } from '../src/health/types.js';
import { type Machine, MachineError, type MachineInfo } from '../src/machine.js';
import { createMuxMachine } from '../src/remote/machine-client.js';
import { serveMachine } from '../src/remote/machine-serve.js';
import type { Mux } from '../src/remote/protocol.js';
import { fakeMachine } from './fake-machine.js';
import { pair, remote, settle } from './remote-pair.js';

const INFO: MachineInfo = { platform: 'linux', arch: 'x64', homedir: '/home/u', tmpdir: '/tmp', path: '/usr/bin', shell: '/bin/sh', agents: [] };
const ROW: ProcessRow = { pid: 10, ppid: 1, startKey: '360000', startedAt: 5, name: 'claude', cpuMs: 7, ram: 9, ptyId: 'P1' };
const TABLE: ProcessTable = { at: 6, cores: 4, ram: 20, bootId: 'boot-1', rows: [ROW] };
const READING: DistroReading = { memory: { used: 1, total: 2 }, stalled: 12.34, bootId: 'boot-1', table: TABLE };

function over(health: Machine['health']): { host: Mux; client: Machine } {
  const { host, machine: far } = pair();
  const served = fakeMachine();
  serveMachine(far, { ...served, health });
  return { host, client: createMuxMachine(host, { id: 'wsl:X', pty: served.pty, info: INFO }) };
}
const answering = (wire: unknown): Machine => over(async () => wire as DistroReading).client;
const ask = async (machine: Machine, ids?: string[], signal = new AbortController().signal, endedIds: string[] = []): Promise<DistroReading | undefined> =>
  machine.health?.(ids && { ptyIds: ids, endedIds }, { signal });
const refusedAs = (code: string) => (err: unknown): boolean => err instanceof MachineError && err.code === code;

test('the ids reach the machine and its whole answer comes back; without ids none are sent (#979)', async () => {
  const asked: unknown[] = [];
  const { client } = over(async (ids) => {
    asked.push(ids);
    return ids === undefined ? { memory: { used: 1, total: 2 } } : READING;
  });
  assert.deepEqual(await ask(client, ['P1', 'P2']), READING);
  assert.deepEqual(await ask(client), { memory: { used: 1, total: 2 } });
  assert.deepEqual(asked, [{ ptyIds: ['P1', 'P2'], endedIds: [] }, undefined]);
  assert.deepEqual(await ask(answering({})), {}, 'a distro that read nothing still answers');
});

test('an unknown field is dropped, at every level (#979)', async () => {
  const extra = { environ: 'probe-secret' };
  const wire = { ...READING, ...extra, memory: { used: 1, total: 2, ...extra }, table: { ...TABLE, ...extra, rows: [{ ...ROW, ...extra }] } };
  assert.deepEqual(await ask(answering(wire), ['P1']), READING);
});

const { ram: _ram, ...ROW_WITHOUT_RAM } = ROW;
const { bootId: _bootId, ...TABLE_WITHOUT_BOOT } = TABLE;
const WRONG: Record<string, unknown> = {
  'no record': 'text',
  'a usage with a field missing': { memory: { used: 1 } },
  'a number as text': { memory: { used: '1', total: 2 } },
  'a figure that is no number': { stalled: Number.NaN },
  'a row with a field missing': { table: { ...TABLE, rows: [ROW_WITHOUT_RAM] } },
  'a name that is no text': { table: { ...TABLE, rows: [{ ...ROW, name: 4 }] } },
  'a pty nobody asked about': { table: { ...TABLE, rows: [{ ...ROW, ptyId: 'P9' }] } },
  'a table with no boot id': { table: TABLE_WITHOUT_BOOT },
  'rows that are no list': { table: { ...TABLE, rows: {} } },
  'a boot id that is no text': { bootId: 4 },
  'a tag nobody asked about': { table: { ...TABLE, rows: [{ ...ROW, tag: 'P9' }] } },
};

test('an answer not of its shape is refused whole, and so is a table nobody asked for (#979)', async () => {
  for (const [what, wire] of Object.entries(WRONG)) await assert.rejects(ask(answering(wire), ['P1']), refusedAs('bad_frame'), what);
  await assert.rejects(ask(answering(READING)), refusedAs('bad_frame'), 'a table nobody asked for');
});

test('a machine without health answers not_supported, and ids that are no texts are bad_params (#979)', async () => {
  const { host, client } = over(undefined);
  await assert.rejects(ask(client), refusedAs('not_supported'));
  await assert.rejects(host.request(1, 'health', [[1]]), remote('bad_params'));
});

test('an aborted call rejects at once, and the abort reaches the machine (#979)', async () => {
  let far: AbortSignal | undefined;
  const { client } = over((_ids, { signal }) => {
    far = signal;
    return new Promise(() => undefined);
  });
  const stop = new AbortController();
  const asking = ask(client, undefined, stop.signal);
  await settle();
  stop.abort();
  await assert.rejects(asking, refusedAs('ABORT_ERR'));
  await settle();
  assert.equal(far?.aborted, true);
});

test('a row of an ended id and its tag cross; ids that are no record of two lists are bad_params (#981)', async () => {
  const left: ProcessRow = { ...ROW, ptyId: 'E1', tag: 'E1' };
  const wire = { ...READING, table: { ...TABLE, rows: [{ ...ROW, tag: 'P1' }, left] } };
  assert.deepEqual(await ask(answering(wire), ['P1'], undefined, ['E1']), wire);
  const { host } = over(async () => ({}));
  for (const params of [[['P1']], [{ ptyIds: ['P1'] }], [{ ptyIds: ['P1'], endedIds: [1] }]]) await assert.rejects(host.request(1, 'health', params), remote('bad_params'));
});
