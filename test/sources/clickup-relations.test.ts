import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import { type OutsideTask, putOutside } from '../../src/sources/clickup-outside.js';
import type { ClickupTask } from '../../src/sources/clickup-queries.js';
import { blockersOf, findBlockers, NO_OTHERS, othersOf, type RowsStore } from '../../src/sources/clickup-relations.js';
import { writeItem } from '../../src/sources/item-sync.js';
import { dependency, iso, task, TEAM } from './clickup-fakes.js';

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
