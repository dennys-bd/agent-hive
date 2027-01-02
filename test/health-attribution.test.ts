import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endedOf, hiveRam, isProvenRow, ptyOf, tableOf } from '../src/health/attribution.js';
import type { EndedPty, RawProcess } from '../src/health/types.js';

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
  assert.deepEqual(tableOf(withMore, { ptys: [{ id: 'A' }], ended: [] }, { daemonPid: 30, at: 7000, cores: 4, platform: 'linux' }), {
    at: 7000, cores: 4, ram: 108,
    rows: [{ pid: 10, ppid: 1, startKey: 's10', startedAt: 10, ram: 5, ...common, tag: 'A' }, { pid: 11, ppid: 10, startKey: 's11', startedAt: 11, ram: 3, ...common }],
  });
});

const DAEMON = 99;
const left = (rows: RawProcess[], ended: EndedPty[], platform: NodeJS.Platform = 'linux', live: { id: string; root?: number }[] = []): Record<string, string> =>
  Object.fromEntries(endedOf(rows, ended, ptyOf(rows, live), DAEMON, platform));

test('a process that lost its parent is its ended pty\'s by its own tag, and its untagged child by its parent\'s (#981)', () => {
  const rows = [row(10, 1, { tag: 'E' }), row(11, 10), row(20, 1)];
  assert.deepEqual(left(rows, [{ id: 'E' }]), { 10: 'E', 11: 'E' });
  assert.deepEqual([isProvenRow({ ptyId: 'E', tag: 'E' }, 'darwin'), isProvenRow({ ptyId: 'E' }, 'darwin'), isProvenRow({ ptyId: 'E' }, 'win32')], [true, false, true]);
});

test('a foreign tag cuts the way up: neither that process nor what is under it is listed (#981)', () => {
  const rows = [row(10, 1, { tag: 'E' }), row(11, 10, { isForeign: true }), row(12, 11), row(13, 12, { tag: 'E' })];
  assert.deepEqual(left(rows, [{ id: 'E' }]), { 10: 'E', 13: 'E' });
});

test('a live pty anywhere above wins over an ended tag (#981)', () => {
  const rows = [row(10, 1, { tag: 'L' }), row(11, 10, { tag: 'E' }), row(12, 11)];
  assert.deepEqual(owners(rows, [{ id: 'L' }]), { 10: 'L', 11: 'L', 12: 'L' });
  assert.deepEqual(left(rows, [{ id: 'E' }], 'linux', [{ id: 'L' }]), {});
});

test('the daemon started from a terminal that ended, and all it started, are in no list (#981)', () => {
  const rows = [row(DAEMON, 1, { tag: 'E', startedAt: 1 }), row(100, DAEMON, { tag: 'E' }), row(101, 100)];
  assert.deepEqual(left(rows, [{ id: 'E' }]), {});
  assert.deepEqual(left([row(DAEMON, 1, { startedAt: 1 }), row(100, DAEMON)], [{ id: 'E', span: { pid: DAEMON, from: 0, to: 200 } }], 'win32'), {});
});

test('on Windows a direct child created inside the span is listed; one before or after it, a grandchild, a foreign one and one of a pty with no exit are not (#981)', () => {
  const ended: EndedPty[] = [{ id: 'E', span: { pid: 7, from: 100, to: 200 } }, { id: 'NoExit' }];
  const rows = [
    row(10, 7, { startedAt: 100 }), row(11, 7, { startedAt: 200 }), row(12, 7, { startedAt: 99 }), row(13, 7, { startedAt: 201 }),
    row(14, 10, { startedAt: 150 }), row(15, 7, { startedAt: 150, isForeign: true }), row(16, 1, { startedAt: 150, tag: 'NoExit' }),
  ];
  assert.deepEqual(left(rows, ended, 'win32'), { 10: 'E', 11: 'E' });
});

test('on Windows the children of a process that took the pid inside the span are its, and those born before it are still the pty\'s (#981)', () => {
  const rows = [row(7, 1, { startedAt: 150 }), row(10, 7, { startedAt: 149 }), row(11, 7, { startedAt: 150 }), row(12, 7, { startedAt: 160 })];
  assert.deepEqual(left(rows, [{ id: 'E', span: { pid: 7, from: 100, to: 200 } }], 'win32'), { 10: 'E' });
});

test('the total counts what the ended ptys left, and their rows cross (#981)', () => {
  const rows = [row(DAEMON, 1, { ram: 100 }), row(10, 1, { ram: 5, tag: 'L' }), row(20, 1, { ram: 7, tag: 'E' }), row(30, 1, { ram: 1000, isForeign: true })];
  const table = tableOf(rows, { ptys: [{ id: 'L' }], ended: [{ id: 'E' }] }, { daemonPid: DAEMON, at: 1, cores: 1, platform: 'linux' });
  assert.deepEqual([table.ram, table.rows.map(({ pid, ptyId, tag }) => [pid, ptyId, tag])], [112, [[10, 'L', 'L'], [20, 'E', 'E']]]);
});
