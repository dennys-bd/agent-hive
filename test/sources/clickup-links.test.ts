import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import { relationsOf } from '../../src/sources/clickup-links.js';
import { type OutsideTask, putOutside } from '../../src/sources/clickup-outside.js';
import type { ClickupTask } from '../../src/sources/clickup-queries.js';
import { NO_OTHERS, othersOf, type RowsStore } from '../../src/sources/clickup-relations.js';
import { writeItem } from '../../src/sources/item-sync.js';
import { iso, task, TEAM } from './clickup-fakes.js';

const SOURCE = `clickup:${TEAM}:7`;
const KEY = 'list:901';
const DONE: ClickupTask = { status: { status: 'done', type: 'done' } };
const LINK = { type: 'linked', direction: 'outward', phrase: 'linked to' } as const;

/** A store with these tasks in List 901. */
async function storeWith(...tasks: ClickupTask[]): Promise<RowsStore & { db: ReadModel }> {
  const { db } = await openReadModel(':memory:');
  for (const t of tasks) writeItem(db, clickupItemOf(SOURCE, KEY, t));
  return { db, source: SOURCE, scope: KEY };
}
const entryOf = (extra: Partial<OutsideTask> = {}): OutsideTask => ({ key: 'CU-x', title: 'Read', isDone: false, isGone: false, updatedAt: iso(5), readAt: iso(5), ...extra });

test('relationsOf names each linked task by its row, its outside entry or its shown id, under one phrase, outward (#1257)', async () => {
  const store = await storeWith(task('b', 1, { custom_id: 'WEB-7', ...DONE }));
  putOutside(store, 'x', entryOf({ key: 'OPS-3' }));
  assert.deepEqual(relationsOf(['b', 'x', 'z'], othersOf(store, ['b', 'x', 'z'])), [
    { id: 'WEB-7', title: 'Task b', state: 'closed', ...LINK }, { id: 'OPS-3', title: 'Read', state: 'open', ...LINK }, { id: 'CU-z', title: '', state: 'open', ...LINK },
  ]);
  assert.deepEqual(relationsOf(undefined, NO_OTHERS), []);
  assert.deepEqual(relationsOf(['b', 7, null], NO_OTHERS).map((r) => r.id), ['CU-b'], 'only ids are read');
});
