import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { type OutsideStore, type OutsideTask, putOutside, readOutside, storedOutside } from '../../src/sources/clickup-outside.js';
import type { ClickupTask } from '../../src/sources/clickup-queries.js';
import { passScope, syncScope } from '../../src/sources/clickup-sync.js';
import { dependency, fakeClickup, iso, page, task, TASKS, TEAM } from './clickup-fakes.js';

const SOURCE = `clickup:${TEAM}:7`;
const KEY = 'list:901';
const LIST = { id: '901', name: 'Sprint', deleted: false, archived: false, space: { id: '701' }, statuses: [{ status: 'to do', type: 'open', orderindex: 0 }] };
const DONE: ClickupTask = { status: { status: 'done', type: 'done' } };
const CLOSED: ClickupTask = { status: { status: 'complete', type: 'closed' } };
const deleted = new ClickupHttpError(404, 'ITEM_013');
const unreachable = new ClickupHttpError(401, 'OAUTH_027');
const limited = new SourceRateLimitError('2026-12-02T11:00:00.000Z');
const clock = (minute: number) => (): number => Date.parse(iso(minute));

const memory = async (): Promise<ReadModel> => (await openReadModel(':memory:')).db;
const storeOf = (db: ReadModel): OutsideStore => ({ db, source: SOURCE, scope: KEY });
const entryOf = (extra: Partial<OutsideTask> = {}): OutsideTask => ({ key: 'CU-x', title: 'Task x', isDone: false, isGone: false, updatedAt: iso(1), readAt: iso(10), ...extra });
const waitsOn = (id: string, ...others: string[]): ClickupTask => task(id, 1, { dependencies: others.map((other) => dependency(id, other)) });

/** A full pass over List 901 at a minute of the clock: what it changed, and the ids of the outside tasks it read. */
async function pass(db: ReadModel, minute: number, tasks: ClickupTask[] | (() => unknown), outside: Record<string, unknown> = {}): Promise<{ changed: boolean; read: string[] }> {
  const answers = Object.fromEntries(Object.entries(outside).map(([id, answer]) => [`/v2/task/${id}`, [answer]]));
  const { call, paths } = fakeClickup({ '/v2/list/901': [LIST], [TASKS]: [typeof tasks === 'function' ? tasks : page(tasks)], ...answers });
  const { changed } = await passScope({ call, db, source: SOURCE, team: TEAM, scope: { kind: 'list', id: '901' }, now: clock(minute) });
  return { changed, read: paths.filter((p) => p.startsWith('/v2/task/')).map((p) => p.split('?')[0].slice('/v2/task/'.length)) };
}

test('one outside task reads by its answer: open, done, closed, archived, deleted or out of reach (#1255)', async () => {
  const { call } = fakeClickup({ '/v2/task/x': [
    task('x', 1, { custom_id: 'OPS-3' }), task('x', 1, DONE), task('x', 1, CLOSED), task('x', 1, { archived: true }), deleted, unreachable, deleted, unreachable, limited,
  ] });
  const read = async (before?: OutsideTask) => (await readOutside(call, 'x', before, clock(10))).entry;
  assert.deepEqual(await read(), entryOf({ key: 'OPS-3' }));
  assert.deepEqual(await read(), entryOf({ isDone: true }));
  assert.deepEqual(await read(), entryOf({ isDone: true }));
  assert.deepEqual(await read(), entryOf({ isDone: true }), 'archived, not done: out of the work');
  const unread = { title: '', updatedAt: '' };
  assert.deepEqual(await read(), entryOf({ ...unread, isDone: true, isGone: true }));
  assert.deepEqual(await read(), entryOf(unread), 'it may be unfinished, so it stays open');
  const before = entryOf({ key: 'OPS-3', title: 'Old name' });
  assert.deepEqual(await read(before), { ...before, isDone: true, isGone: true, updatedAt: '' });
  assert.deepEqual(await read(before), { ...before, updatedAt: '' });
  await assert.rejects(read(), (err) => err === limited);
});

test('a pass reads only the outside tasks that hold a task not done, each once (#1255)', async () => {
  const db = await memory();
  const tasks = [
    waitsOn('a', 'x', 'b'), waitsOn('b', 'x'), task('c', 1, { ...DONE, dependencies: [dependency('c', 'z')] }), task('d', 1, { dependencies: [dependency('w', 'd')] }),
  ];
  assert.deepEqual(await pass(db, 10, tasks, { x: task('x', 1) }), { changed: true, read: ['x'] });
  assert.deepEqual([...storedOutside(storeOf(db))], [['x', entryOf()]]);
  assert.deepEqual(await pass(db, 20, tasks, { x: task('x', 1) }), { changed: false, read: ['x'] }, 'a later read alone is no change');
  assert.equal(storedOutside(storeOf(db)).get('x')?.readAt, iso(20));
  assert.deepEqual(await pass(db, 30, tasks, { x: task('x', 2, DONE) }), { changed: true, read: ['x'] });
  assert.equal(storedOutside(storeOf(db)).get('x')?.isDone, true);
});

test('a pass reads at most 20, the never read first, then the ones read longest ago (#1255)', async () => {
  const db = await memory();
  const ids = Array.from({ length: 22 }, (_, i) => `o${String(i + 1).padStart(2, '0')}`);
  const outside = Object.fromEntries(ids.map((id) => [id, task(id, 1)]));
  assert.deepEqual((await pass(db, 10, [waitsOn('a', ...ids)], outside)).read, ids.slice(0, 20));
  assert.deepEqual((await pass(db, 20, [waitsOn('a', ...ids)], outside)).read, [...ids.slice(20), ...ids.slice(0, 18)]);
  assert.deepEqual((await pass(db, 30, [waitsOn('a', ...ids)], outside)).read.slice(0, 2), ids.slice(18, 20));
});

test('a rate limit stops the outside reads and the pass is stored; another failure goes on to the next task (#1255)', async () => {
  const db = await memory();
  await pass(db, 10, [waitsOn('a', 'x', 'y', 'z')], { x: task('x', 1), y: task('y', 1), z: task('z', 1) });
  const renamed = { ...waitsOn('a', 'x', 'y', 'z'), name: 'Renamed', date_updated: task('a', 2).date_updated };
  const { read } = await pass(db, 20, [renamed], { x: new ClickupHttpError(500), y: limited, z: task('z', 1, DONE) });
  assert.deepEqual(read, ['x', 'y']);
  assert.equal(db.items.items(SOURCE, ['a'])[0]?.item.data.title, 'Renamed');
  const stored = storedOutside(storeOf(db));
  assert.deepEqual(['x', 'y', 'z'].map((id) => [stored.get(id)?.title, stored.get(id)?.isDone, stored.get(id)?.readAt]),
    [['Task x', false, iso(20)], ['Task y', false, iso(10)], ['Task z', false, iso(10)]]);
});

test('an entry goes when no task names it, or when its own task enters the scope (#1255)', async () => {
  const db = await memory();
  await pass(db, 10, [waitsOn('a', 'x')], { x: task('x', 1) });
  assert.deepEqual(await pass(db, 20, [waitsOn('a', 'x'), task('x', 1)]), { changed: true, read: [] });
  assert.equal(storedOutside(storeOf(db)).size, 0);
  await pass(db, 30, [waitsOn('a', 'y')], { y: task('y', 1) });
  assert.equal(storedOutside(storeOf(db)).size, 1);
  await pass(db, 40, [task('a', 1)]);
  assert.equal(storedOutside(storeOf(db)).size, 0);
});

test('an entry a write stored while the pass read is kept (#1255)', async () => {
  const db = await memory();
  const written = entryOf({ title: 'Written', readAt: iso(11) });
  const during = () => {
    putOutside(storeOf(db), 'x', written);
    return page([waitsOn('a', 'x')]);
  };
  await pass(db, 10, during, { x: task('x', 1) });
  assert.deepEqual(storedOutside(storeOf(db)).get('x'), written);
});

test('a failed read never passes for later than what a write stored while it waited (#1255)', async () => {
  const db = await memory();
  await pass(db, 10, [waitsOn('a', 'x')], { x: task('x', 1) });
  let minute = 20;
  const written = entryOf({ title: 'Written', readAt: iso(22) });
  const { call } = fakeClickup({ '/v2/list/901': [LIST], [TASKS]: [page([waitsOn('a', 'x')])], '/v2/task/x': [() => {
    putOutside(storeOf(db), 'x', written);
    minute = 25;
    return new ClickupHttpError(500);
  }] });
  await passScope({ call, db, source: SOURCE, team: TEAM, scope: { kind: 'list', id: '901' }, now: () => clock(minute)() });
  assert.deepEqual(storedOutside(storeOf(db)).get('x'), written);
});

test('the pass stores its tasks before it reads the outside ones, so a slow read never lets it undo a later write (#1255)', async () => {
  const db = await memory();
  let stored: unknown;
  await pass(db, 10, [waitsOn('a', 'x')], { x: () => {
    stored = db.items.items(SOURCE, ['a'])[0]?.item.nodeId;
    return task('x', 1);
  } });
  assert.equal(stored, 'a');
});

test('a task a round removes as archived no longer holds the ones that wait on it, with no read of its own (#1255)', async () => {
  const db = await memory();
  await pass(db, 10, [waitsOn('a', 'b'), task('b', 1, DONE)]);
  const { call, paths } = fakeClickup({ [TASKS]: [page([]), page([task('b', 2, { ...DONE, archived: true }), task('z', 2, { archived: true })])] });
  assert.deepEqual(await syncScope({ call, db, source: SOURCE, team: TEAM, scope: { kind: 'list', id: '901' }, now: clock(20) }), { changed: true });
  assert.equal(paths.length, 2);
  assert.deepEqual([...storedOutside(storeOf(db))], [['b', entryOf({ key: 'CU-b', title: 'Task b', isDone: true, updatedAt: iso(2), readAt: iso(20) })]], 'only the ones that had a row');
});

test('a snapshot that does not parse is empty, and an entry of another shape is none (#1255)', async () => {
  const db = await memory();
  const put = (cursor: string | null): void => db.setScope(SOURCE, KEY, 'outside', { cursor, etag: null, syncedAt: iso(1) });
  for (const cursor of [null, 'not json', '[]', '"x"', '{"x":{"key":1}}']) {
    put(cursor);
    assert.equal(storedOutside(storeOf(db)).size, 0, String(cursor));
  }
  put(JSON.stringify({ x: entryOf(), y: null }));
  assert.deepEqual([...storedOutside(storeOf(db)).keys()], ['x']);
});
