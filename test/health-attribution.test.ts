import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiveRam, ptyOf, tableOf } from '../src/health/attribution.js';
import type { RawProcess } from '../src/health/types.js';

const row = (pid: number, ppid: number, over: Partial<RawProcess> = {}): RawProcess =>
  ({ pid, ppid, startKey: `s${pid}`, startedAt: pid, name: 'x', cpuMs: 0, ram: 1, ...over });
const owners = (rows: RawProcess[], ptys: { id: string; root?: number }[]): Record<string, string> => Object.fromEntries(ptyOf(rows, ptys));

test('a tagged process is its pty\'s even with its parent gone, and an untagged one takes its nearest ancestor\'s (#978)', () => {
  const rows = [row(1, 0), row(10, 1, { tag: 'A' }), row(20, 1, { tag: 'A' }), row(21, 20), row(22, 21), row(30, 1)];
  assert.deepEqual(owners(rows, [{ id: 'A' }]), { 10: 'A', 20: 'A', 21: 'A', 22: 'A' });
});

test('a known root owns what is under it, with no tag at all (#978)', () => {
  assert.deepEqual(owners([row(10, 1), row(11, 10), row(12, 11)], [{ id: 'A', root: 10 }]), { 10: 'A', 11: 'A', 12: 'A' });
});

test('a captured session inside a terminal keeps its own pty: the nearest tag wins (#978)', () => {
  const rows = [row(10, 1), row(11, 10, { tag: 'T' }), row(12, 11, { tag: 'S' }), row(13, 12)];
  assert.deepEqual(owners(rows, [{ id: 'T', root: 10 }, { id: 'S' }]), { 10: 'T', 11: 'T', 12: 'S', 13: 'S' });
});

test('a tag nobody asked about counts as none (#978)', () => {
  const rows = [row(10, 1, { tag: 'A' }), row(11, 10, { tag: 'nested' }), row(20, 1, { tag: 'foreign' })];
  assert.deepEqual(owners(rows, [{ id: 'A' }]), { 10: 'A', 11: 'A' });
});

test('a loop of parents ends, and a parent younger than its child is a reused pid (#978)', () => {
  const loop = [row(5, 6, { startedAt: 1 }), row(6, 5, { startedAt: 1 })];
  assert.deepEqual(owners(loop, [{ id: 'A' }]), {});
  const reused = [row(10, 1, { startedAt: 100, tag: 'A' }), row(11, 10, { startedAt: 50 })];
  assert.deepEqual(owners(reused, [{ id: 'A' }]), { 10: 'A' });
});

test('the Hive\'s total is the ptys\' processes and the daemon\'s tree, each pid once (#978)', () => {
  const rows = [row(1, 0, { ram: 1000 }), row(2, 1, { ram: 100 }), row(3, 2, { ram: 10 }), row(4, 3, { ram: 5, tag: 'A' }), row(5, 1, { ram: 3, tag: 'A' }), row(6, 1, { ram: 7777 })];
  assert.equal(hiveRam(rows, ptyOf(rows, [{ id: 'A', root: 3 }]), 2), 118);
});

test('tableOf holds the rows of the ptys asked about, each field named, and the Hive\'s total (#979)', () => {
  const rows = [row(1, 0, { ram: 1000 }), row(10, 1, { ram: 5, tag: 'A' }), row(11, 10, { ram: 3 }), row(20, 1, { ram: 50, tag: 'foreign' }), row(30, 1, { ram: 100 })];
  const withMore = rows.map((raw) => ({ ...raw, environ: 'PROBE_TOKEN=probe-secret' }));
  const common = { name: 'x', cpuMs: 0, ptyId: 'A' };
  assert.deepEqual(tableOf(withMore, [{ id: 'A' }], 30, 7000, 4), {
    at: 7000, cores: 4, ram: 108,
    rows: [{ pid: 10, ppid: 1, startKey: 's10', startedAt: 10, ram: 5, ...common }, { pid: 11, ppid: 10, startKey: 's11', startedAt: 11, ram: 3, ...common }],
  });
});
