// A distro's health over the mux (#979): one request, and an answer checked field by field at the boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type DistroReading, END_OUTCOMES, type EndOutcome, type EndTarget, type ProcessRow, type ProcessTable } from '../src/health/types.js';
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

test('a row\'s ports cross the mux, and a row with none has no key (#980)', async () => {
  const reading = { table: { ...TABLE, rows: [{ ...ROW, ports: [1, 65_535] }, { ...ROW, pid: 11 }] } };
  assert.deepEqual(await ask(answering(reading), ['P1']), reading);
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
  'ports that are no list': { table: { ...TABLE, rows: [{ ...ROW, ports: 3000 }] } },
  'a port 0': { table: { ...TABLE, rows: [{ ...ROW, ports: [0] }] } },
  'a port over 65535': { table: { ...TABLE, rows: [{ ...ROW, ports: [3000, 65_536] }] } },
  'a port that is no integer': { table: { ...TABLE, rows: [{ ...ROW, ports: [1.5] }] } },
  'a port as text': { table: { ...TABLE, rows: [{ ...ROW, ports: ['3000'] }] } },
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

const TARGET: EndTarget = { pid: 10, startKey: '360000', ptyId: 'E1', bootId: 'boot-1' };
const ASKED = { ptyIds: ['P1'], endedIds: ['E1'] };
function ending(endProcess: Machine['endProcess']): { host: Mux; client: Machine } {
  const { host, machine: far } = pair();
  const served = fakeMachine();
  serveMachine(far, { ...served, endProcess });
  return { host, client: createMuxMachine(host, { id: 'wsl:X', pty: served.pty, info: INFO }) };
}
const endOn = async (client: Machine, signal = new AbortController().signal): Promise<EndOutcome | undefined> => client.endProcess?.(TARGET, ASKED, { signal });

test('a target and the ids cross, without what is not theirs, and each outcome comes back; an unknown one is refused (#981)', async () => {
  const got: unknown[] = [];
  for (const outcome of END_OUTCOMES) {
    const { client } = ending(async (...args) => { got.push(args.slice(0, 2)); return outcome; });
    assert.equal(await endOn(client), outcome);
  }
  assert.deepEqual(got[0], [TARGET, ASKED]);
  const { host } = ending(async (...args) => { got.push(args.slice(0, 2)); return 'gone'; });
  await host.request(1, 'endProcess', [{ ...TARGET, more: 1 }, { ...ASKED, more: 1 }]);
  assert.deepEqual(got.at(-1), [TARGET, ASKED]);
  for (const wrong of ['done', undefined, 4]) await assert.rejects(endOn(ending(async () => wrong as EndOutcome).client), refusedAs('bad_frame'));
});

test('a target that is not one never reaches the machine: a pid of a group or of init, or no boot id (#981)', async () => {
  const { host } = ending(async () => assert.fail('asked'));
  for (const over of [{ pid: 1 }, { pid: 0 }, { pid: -10 }, { pid: 10.5 }, { pid: '10' }, { startKey: undefined }, { bootId: undefined }, { ptyId: 4 }]) {
    await assert.rejects(host.request(1, 'endProcess', [{ ...TARGET, ...over }, ASKED]), remote('bad_params'), JSON.stringify(over));
  }
  await assert.rejects(endOn(ending(undefined).client), refusedAs('not_supported'));
});
