import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadBlockerRefError, BlockerRefNotFoundError, CircularBlockerError, RelationRereadError, SelfBlockerError } from '../../src/blocker-errors.js';
import { ItemNotOnSourceError } from '../../src/field-values.js';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import { type OutsideTask, putOutside, storedOutside } from '../../src/sources/clickup-outside.js';
import type { ClickupTask } from '../../src/sources/clickup-queries.js';
import { blockersOf, findBlockers, NO_OTHERS, othersOf, relate, type RowsStore } from '../../src/sources/clickup-relations.js';
import { writeItem } from '../../src/sources/item-sync.js';
import type { BlockerChange } from '../../src/types.js';
import { dependency, fakeClickupApi, iso, task, TEAM } from './clickup-fakes.js';

const SOURCE = `clickup:${TEAM}:7`;
const KEY = 'list:901';
const DONE: ClickupTask = { status: { status: 'done', type: 'done' } };
const CLOSED: ClickupTask = { status: { status: 'complete', type: 'closed' } };

/** A store with these tasks in List 901. */
async function storeWith(...tasks: ClickupTask[]): Promise<RowsStore & { db: ReadModel }> {
  const { db } = await openReadModel(':memory:');
  for (const t of tasks) writeItem(db, clickupItemOf(SOURCE, KEY, t));
  return { db, source: SOURCE, scope: KEY };
}
const waitsOn = (id: string, ...others: string[]): ClickupTask => task(id, 1, { dependencies: others.map((other) => dependency(id, other)) });
const entryOf = (extra: Partial<OutsideTask> = {}): OutsideTask => ({ key: 'CU-x', title: 'Read', isDone: false, isGone: false, updatedAt: iso(5), readAt: iso(5), ...extra });

test('one dependency is a blocked by for the task that waits and a blocking for the other; done and closed no longer hold (#1255)', async () => {
  const store = await storeWith(task('b', 1, { custom_id: 'WEB-7' }), task('c', 1, DONE), task('d', 1, CLOSED));
  const dependencies = ['b', 'c', 'd', 'z'].map((dependsOn) => ({ taskId: 'a', dependsOn }));
  const otherOf = othersOf(store, ['b', 'c', 'd', 'z']);
  assert.deepEqual(blockersOf('a', dependencies, otherOf), {
    blockedBy: [
      { id: 'WEB-7', title: 'Task b', state: 'open' }, { id: 'CU-c', title: 'Task c', state: 'closed' }, { id: 'CU-d', title: 'Task d', state: 'closed' },
      { id: 'CU-z', title: '', state: 'open' },
    ],
    blocking: [],
  });
  assert.deepEqual(blockersOf('z', dependencies, NO_OTHERS), { blockedBy: [], blocking: [{ id: 'CU-a', title: '', state: 'open' }] });
  assert.deepEqual(blockersOf('a', [...dependencies.slice(0, 1), ...dependencies.slice(0, 1), { taskId: 'a' }, 'b'], NO_OTHERS).blockedBy.length, 1);
  assert.deepEqual(blockersOf('a', undefined, NO_OTHERS), { blockedBy: [], blocking: [] });
});

test('another task reads by its own row, else as deleted, else by the newer of the snapshot and another scope\'s row (#1255)', async () => {
  const titleWith = async (entry: OutsideTask | undefined, scope: string | undefined): Promise<string | undefined> => {
    const store = await storeWith();
    if (entry !== undefined) putOutside(store, 'x', entry);
    if (scope !== undefined) writeItem(store.db, clickupItemOf(SOURCE, scope, task('x', 5, { name: 'Row' })));
    return othersOf(store, ['x'])('x')?.title;
  };
  assert.equal(await titleWith(undefined, undefined), undefined);
  assert.equal(await titleWith(entryOf({ isGone: true, updatedAt: iso(9) }), KEY), 'Row', 'its own row');
  assert.equal(await titleWith(entryOf({ isGone: true, updatedAt: '' }), 'list:902'), 'Read', 'deleted: the other scope has not seen it yet');
  assert.equal(await titleWith(entryOf({ updatedAt: iso(4) }), 'list:902'), 'Row');
  assert.equal(await titleWith(entryOf({ updatedAt: iso(5) }), 'list:902'), 'Read', 'a tie: only the snapshot knows it was archived');
  assert.equal(await titleWith(entryOf({ updatedAt: iso(6) }), 'list:902'), 'Read');
  assert.equal(await titleWith(undefined, 'list:902'), 'Row');
  assert.equal(await titleWith(entryOf(), undefined), 'Read');
});

test('the search answers the scope\'s tasks by title, custom id or internal id, newest first, at most 8, never the task itself (#1255)', async () => {
  const store = await storeWith(
    task('abc1', 1, { name: 'Pager rewrite' }), task('abc2', 3, { name: 'pager docs', ...DONE }), task('abc3', 2, { name: 'Other', custom_id: 'WEB-7' }),
  );
  writeItem(store.db, clickupItemOf(SOURCE, 'list:902', task('abc9', 9, { name: 'Pager elsewhere' })));
  assert.deepEqual(findBlockers(store, 'zzz', ' PAGER '), [{ id: 'CU-abc2', title: 'pager docs', state: 'closed' }, { id: 'CU-abc1', title: 'Pager rewrite', state: 'open' }]);
  assert.deepEqual(findBlockers(store, 'abc2', 'pager').map((r) => r.id), ['CU-abc1']);
  assert.deepEqual(findBlockers(store, 'zzz', 'web-7').map((r) => r.id), ['WEB-7']);
  assert.deepEqual(findBlockers(store, 'zzz', 'abc3').map((r) => r.id), ['WEB-7'], 'by internal id');
  assert.deepEqual([findBlockers(store, 'zzz', '  '), findBlockers(undefined, 'zzz', 'pager')], [[], []]);
  const many = await storeWith(...Array.from({ length: 12 }, (_, i) => task(`t${i}`, i)));
  assert.equal(findBlockers(many, 'zzz', 'task').length, 8);
});

test('a task that waits on a stored one lists it, with the whole dependency read from its row (#1255)', async () => {
  const store = await storeWith(waitsOn('a', 'b'), task('b', 1));
  const [row] = store.db.items.items(SOURCE, ['a']);
  assert.deepEqual(blockersOf('a', row.item.data.dependencies, othersOf(store, ['b'])).blockedBy, [{ id: 'CU-b', title: 'Task b', state: 'open' }]);
});

const deleted = new ClickupHttpError(404, 'ITEM_013');
const unreachable = new ClickupHttpError(401, 'OAUTH_027');
const limited = new SourceRateLimitError('2026-12-02T11:00:00.000Z');
const add = (ref: string, kind: BlockerChange['kind'] = 'blockedBy'): BlockerChange => ({ action: 'add', kind, ref });
const remove = (ref: string, kind: BlockerChange['kind'] = 'blockedBy'): BlockerChange => ({ action: 'remove', kind, ref });
const blocking = (id: string, ...waiting: string[]): ClickupTask => task(id, 1, { dependencies: waiting.map((w) => dependency(w, id)) });

/** relate on task `a` over these answers: what it answered, the requests in order and the bodies. Deletes are listed with their query. */
async function run(answers: Record<string, unknown[]>, change: BlockerChange, store?: RowsStore) {
  const fake = fakeClickupApi(answers);
  const requests: string[] = [];
  const call = (path: string, init: RequestInit = {}): Promise<unknown> => {
    requests.push(`${init.method ?? 'GET'} ${init.method === 'DELETE' ? path : path.split('?')[0]}`);
    return fake.call(path, init);
  };
  const outcome = await relate({ call, team: TEAM, entryOf: () => undefined, ...(store === undefined ? {} : { store }) }, 'a', change)
    .then((written) => ({ written, err: undefined }), (err: unknown) => ({ written: undefined, err }));
  return { ...outcome, requests, bodies: fake.bodies };
}
const dependenciesIn = (store: RowsStore, id: string): unknown => store.db.items.items(SOURCE, [id])[0]?.item.data.dependencies;

test('an add as blocked by a stored task costs no lookup, and both rows learn of it (#1255)', async () => {
  const store = await storeWith(task('a', 1), task('b', 1, { custom_id: 'WEB-7' }));
  const after = task('b', 1, { custom_id: 'WEB-7', dependencies: [dependency('a', 'b')] });
  const { written, requests, bodies } = await run(
    { 'GET /v2/task/a': [task('a', 1), waitsOn('a', 'b')], 'POST /v2/task/a/dependency': [{}], 'GET /v2/task/b': [after] }, add('WEB-7'), store,
  );
  assert.deepEqual(written, { blockers: { blockedBy: [{ id: 'WEB-7', title: 'Task b', state: 'open' }], blocking: [] } });
  assert.deepEqual(requests, ['GET /v2/task/a', 'POST /v2/task/a/dependency', 'GET /v2/task/a', 'GET /v2/task/b']);
  assert.deepEqual(bodies, [{ depends_on: 'b' }]);
  for (const id of ['a', 'b']) assert.deepEqual(dependenciesIn(store, id), [{ taskId: 'a', dependsOn: 'b' }], id);
});

test('an add as blocking holds the other task at once, in the row and the scope it has; a removal frees it (#1255)', async () => {
  const store = await storeWith(task('a', 1));
  writeItem(store.db, clickupItemOf(SOURCE, 'list:902', task('b', 1)));
  const added = await run({
    'GET /v2/task/a': [task('a', 1), blocking('a', 'b')], 'GET /v2/task/b': [task('b', 1), waitsOn('b', 'a')], 'POST /v2/task/a/dependency': [{}],
  }, add('CU-b', 'blocking'), store);
  assert.deepEqual(added.written?.blockers, { blockedBy: [], blocking: [{ id: 'CU-b', title: 'Task b', state: 'open' }] });
  assert.deepEqual(added.bodies, [{ dependency_of: 'b' }]);
  const [row] = store.db.items.items(SOURCE, ['b']);
  assert.deepEqual([row.item.scope, row.item.data.dependencies], ['list:902', [{ taskId: 'b', dependsOn: 'a' }]]);
  const removed = await run({
    'GET /v2/task/a': [blocking('a', 'b'), task('a', 1)], 'GET /v2/task/b': [task('b', 1)], 'DELETE /v2/task/b/dependency': [undefined],
  }, remove('CU-b', 'blocking'), store);
  assert.deepEqual(removed.written?.blockers, { blockedBy: [], blocking: [] });
  assert.equal(removed.requests[1], 'DELETE /v2/task/b/dependency?depends_on=a');
  assert.deepEqual(dependenciesIn(store, 'b'), []);
});

test('a blocker that is deleted or out of reach is removed by the id it shows, with no lookup (#1255)', async () => {
  for (const answer of [deleted, unreachable]) {
    const store = await storeWith(waitsOn('a', 'x'));
    const { written, requests } = await run({
      'GET /v2/task/a': [waitsOn('a', 'x'), task('a', 1)], 'DELETE /v2/task/a/dependency': [undefined], 'GET /v2/task/x': [answer],
    }, remove('CU-x'), store);
    assert.deepEqual(written, { blockers: { blockedBy: [], blocking: [] } });
    assert.deepEqual(requests, ['GET /v2/task/a', 'DELETE /v2/task/a/dependency?depends_on=x', 'GET /v2/task/a', 'GET /v2/task/x']);
  }
});

test('a removal finds the blocker by the custom id the snapshot shows (#1255)', async () => {
  const store = await storeWith(waitsOn('a', 'x'));
  putOutside(store, 'x', entryOf({ key: 'OPS-3' }));
  const { requests } = await run({
    'GET /v2/task/a': [waitsOn('a', 'x'), task('a', 1)], 'DELETE /v2/task/a/dependency': [undefined], 'GET /v2/task/x': [unreachable],
  }, remove('OPS-3'), store);
  assert.equal(requests[1], 'DELETE /v2/task/a/dependency?depends_on=x');
});

test('every form of a ref finds its task, and CU- with digits is a custom id first (#1255)', async () => {
  const found = async (ref: string, lookup: Record<string, unknown[]>, id: string) => {
    const { bodies, err } = await run({
      'GET /v2/task/a': [task('a', 1), waitsOn('a', id)], 'POST /v2/task/a/dependency': [{}], [`GET /v2/task/${id}`]: [task(id, 1), task(id, 1)], ...lookup,
    }, add(ref), await storeWith());
    assert.equal(err, undefined, ref);
    return bodies;
  };
  const custom = (key: string, id: string) => ({ [`GET /v2/task/${key}`]: [task(id, 1, { custom_id: key })] });
  assert.deepEqual(await found('CU-86abc', {}, '86abc'), [{ depends_on: '86abc' }]);
  assert.deepEqual(await found('https://app.clickup.com/t/86abc', {}, '86abc'), [{ depends_on: '86abc' }]);
  assert.deepEqual(await found('ABC-12', custom('ABC-12', '86abc'), '86abc'), [{ depends_on: '86abc' }]);
  assert.deepEqual(await found(`https://app.clickup.com/t/${TEAM}/ABC-12`, custom('ABC-12', '86abc'), '86abc'), [{ depends_on: '86abc' }]);
  assert.deepEqual(await found('CU-12', custom('CU-12', '86abc'), '86abc'), [{ depends_on: '86abc' }]);
  assert.deepEqual(await found('CU-12', { 'GET /v2/task/CU-12': [unreachable] }, '12'), [{ depends_on: '12' }]);
});

test('a malformed ref, one nothing answers, the task\'s own and one of another team are refused, and nothing is written (#1255)', async () => {
  const store = await storeWith(task('a', 1));
  const own = { 'GET /v2/task/a': [task('a', 1)] };
  const cases: [string, Record<string, unknown[]>, new (...args: never[]) => Error, string[]][] = [
    ['86abc', {}, BadBlockerRefError, []],
    ['https://app.clickup.com/t/9002/ABC-12', {}, BlockerRefNotFoundError, []],
    ['CU-a', own, SelfBlockerError, ['GET /v2/task/a']],
    ['CU-zz', { ...own, 'GET /v2/task/zz': [deleted] }, BlockerRefNotFoundError, ['GET /v2/task/a', 'GET /v2/task/zz']],
    ['ABC-9', { ...own, 'GET /v2/task/ABC-9': [unreachable] }, BlockerRefNotFoundError, ['GET /v2/task/a', 'GET /v2/task/ABC-9']],
    ['CU-b', { 'GET /v2/task/a': [deleted] }, ItemNotOnSourceError, ['GET /v2/task/a']],
  ];
  for (const [ref, answers, type, expected] of cases) {
    const { err, requests } = await run(answers, add(ref), store);
    assert.ok(err instanceof type, `${ref}: ${String(err)}`);
    assert.deepEqual(requests, expected, ref);
  }
  assert.equal((await run({ 'GET /v2/task/a': [task('a', 1)], 'GET /v2/task/zz': [limited] }, add('CU-zz'), store)).err, limited, 'a limit is no unknown ref');
});

test('a change that already holds sends nothing and answers the blockers (#1255)', async () => {
  const store = await storeWith(waitsOn('a', 'b'), task('b', 1), task('c', 1));
  const held = { blockers: { blockedBy: [{ id: 'CU-b', title: 'Task b', state: 'open' }], blocking: [] } };
  for (const change of [add('CU-b'), remove('CU-c'), remove('CU-b', 'blocking')]) {
    const { written, requests } = await run({ 'GET /v2/task/a': [waitsOn('a', 'b')] }, change, store);
    assert.deepEqual([written, requests], [held, ['GET /v2/task/a']], JSON.stringify(change));
  }
});

test('a change made in ClickUp meanwhile sends nothing, but its row learns of it (#1255)', async () => {
  const store = await storeWith(task('a', 1), task('b', 1));
  await run({ 'GET /v2/task/a': [waitsOn('a', 'b')] }, add('CU-b'), store);
  assert.deepEqual(dependenciesIn(store, 'a'), [{ taskId: 'a', dependsOn: 'b' }]);
  await run({ 'GET /v2/task/a': [task('a', 1)] }, remove('CU-b'), store);
  assert.deepEqual(dependenciesIn(store, 'a'), []);
});

test('a newer write that lands while the ref is looked up stays (#1255)', async () => {
  const store = await storeWith(task('a', 1), task('b', 1));
  const call = async (path: string): Promise<unknown> => {
    if (path.startsWith('/v2/task/a?')) return waitsOn('a', 'x');
    writeItem(store.db, clickupItemOf(SOURCE, KEY, waitsOn('a', 'b', 'x')), 'write');
    return task('x', 1);
  };
  await relate({ call, team: TEAM, store, entryOf: () => undefined }, 'a', add('CU-x'));
  assert.deepEqual(dependenciesIn(store, 'a'), [{ taskId: 'a', dependsOn: 'b' }, { taskId: 'a', dependsOn: 'x' }]);
});

test('a circular dependency is refused as one, any other refusal propagates, and nothing is read after either (#1255)', async () => {
  const store = await storeWith(task('a', 1), task('b', 1));
  const refusedWith = (answer: Error) => run({ 'GET /v2/task/a': [task('a', 1)], 'POST /v2/task/a/dependency': [answer] }, add('CU-b'), store);
  const circular = await refusedWith(new ClickupHttpError(400, 'DEPENDS_012'));
  assert.ok(circular.err instanceof CircularBlockerError);
  const other = new ClickupHttpError(403, 'ACCESS_001');
  const refused = await refusedWith(other);
  assert.equal(refused.err, other);
  assert.deepEqual([circular.requests.length, refused.requests.length], [2, 2]);
});

test('a task with no row gets none, and the other one enters the snapshot (#1255)', async () => {
  const store = await storeWith();
  await run({ 'GET /v2/task/a': [task('a', 1), waitsOn('a', 'x')], 'GET /v2/task/x': [task('x', 1), task('x', 1)], 'POST /v2/task/a/dependency': [{}] }, add('CU-x'), store);
  assert.deepEqual(store.db.items.items(SOURCE, ['a', 'x']), []);
  assert.equal(storedOutside(store).get('x')?.title, 'Task x');
});

test('a re-read that fails after the write says so, with the own blockers when they were read (#1255)', async () => {
  const store = await storeWith(task('a', 1), task('b', 1));
  const own = await run({ 'GET /v2/task/a': [task('a', 1), limited], 'POST /v2/task/a/dependency': [{}] }, add('CU-b'), store);
  assert.ok(own.err instanceof RelationRereadError);
  assert.equal(own.err.blockers, undefined);
  const other = await run({ 'GET /v2/task/a': [task('a', 1), waitsOn('a', 'b')], 'POST /v2/task/a/dependency': [{}], 'GET /v2/task/b': [limited] }, add('CU-b'), store);
  assert.ok(other.err instanceof RelationRereadError);
  assert.deepEqual(other.err.blockers?.blockedBy, [{ id: 'CU-b', title: 'Task b', state: 'open' }]);
});

test('with no read model a write answers the blockers from the live reads (#1255)', async () => {
  const { written } = await run({ 'GET /v2/task/a': [task('a', 1), waitsOn('a', 'x')], 'GET /v2/task/x': [task('x', 1), task('x', 1, DONE)], 'POST /v2/task/a/dependency': [{}] }, add('CU-x'));
  assert.deepEqual(written, { blockers: { blockedBy: [{ id: 'CU-x', title: 'Task x', state: 'closed' }], blocking: [] } });
});
