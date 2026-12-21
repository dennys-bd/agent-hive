import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClickupCredential } from '../../src/credentials.js';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { passScope, writeLost } from '../../src/sources/clickup-sync.js';
import type { ClickupCall, ClickupTask } from '../../src/sources/clickup-queries.js';
import { type ClickupSourceConfig, createClickupSource } from '../../src/sources/clickup.js';
import type { FilterRule, Source } from '../../src/types.js';
import { CLICKUP_ENTRY } from '../fakes.js';
import { fakeClickup, page, task, TASKS, TEAM } from './clickup-fakes.js';

const ROWS = `clickup:${TEAM}:7`;
const CRED: ClickupCredential = { token: 'fake-token-1254', userId: '7', name: 'Ana Lima', teamName: 'Acme' };
const STATUSES = [{ status: 'to do', type: 'open', orderindex: 0 }, { status: 'in progress', type: 'custom', orderindex: 1 }, { status: 'done', type: 'closed', orderindex: 2 }];
const LIST = { id: '901', name: 'Sprint', deleted: false, archived: false, space: { id: '701' }, statuses: STATUSES };
const SCOPE = { kind: 'list', id: '901' } as const;

async function seeded(tasks: ClickupTask[]): Promise<ReadModel> {
  const { db } = await openReadModel(':memory:');
  await passScope({ call: fakeClickup({ '/v2/list/901': [LIST], [TASKS]: [page(tasks)] }).call, db, source: ROWS, team: TEAM, scope: SCOPE });
  return db;
}
const adapter = (call: ClickupCall, db?: ReadModel, source: Partial<ClickupSourceConfig> = {}): Source =>
  createClickupSource({ ...CLICKUP_ENTRY, ...source }, [{ column: 'To Do', by: 'fila' }], {
    call, credential: async () => CRED, renewName: async () => {}, ...(db === undefined ? {} : { items: { db } }),
  });

test('without fresh the view answers the stored statuses, fields and every task, with no call to ClickUp (#1254)', async () => {
  const db = await seeded([task('b', 2), task('a', 1, { status: { status: 'done', type: 'closed', orderindex: 2 } })]);
  const fake = fakeClickup({});
  const view = await adapter(fake.call, db).project!();
  assert.deepEqual(view.statuses.map((s) => s.name), ['to do', 'in progress', 'done']);
  assert.deepEqual(view.items.map((i) => [i.id, i.status, i.out]), [['CU-a', 'done', undefined], ['CU-b', 'To Do', undefined]]);
  assert.deepEqual([view.builtins, view.truncated], [{ status: 0, labels: 0, assignees: 0 }, false]);
  assert.ok(Array.isArray(view.fields));
  assert.deepEqual(fake.paths, []);
});

test('fresh runs a round and the full pass before the read, so a new task appears (#1254)', async () => {
  const db = await seeded([task('a', 1)]);
  const fake = fakeClickup({ '/v2/list/901': [LIST, LIST], [TASKS]: [page([task('n', 5)]), page([]), page([task('a', 1), task('n', 5)]), page([])] });
  const view = await adapter(fake.call, db).project!({ fresh: true });
  assert.ok(fake.paths.length > 0);
  assert.deepEqual(view.items.map((i) => i.id).sort(), ['CU-a', 'CU-n']);
});

test('a task the filter excludes stays in the view as out filter (#1254)', async () => {
  const db = await seeded([task('a', 1), task('b', 2, { tags: [{ name: 'other' }] })]);
  const filter: FilterRule[] = [{ field: 'label', op: 'any', values: ['api'] }];
  const view = await adapter(fakeClickup({}).call, db, { filter }).project!();
  assert.deepEqual(view.items.map((i) => [i.id, i.out]), [['CU-a', undefined], ['CU-b', 'filter']]);
});

test('project is handed only with a store (#1254)', async () => {
  const call = fakeClickup({}).call;
  assert.equal(adapter(call).project, undefined);
  assert.equal(typeof adapter(call, await seeded([])).project, 'function');
});

test('a subtask names its parent by the shown id of its parent row, so the table nests it (#1254)', async () => {
  const db = await seeded([task('p', 1, { custom_id: 'DEV-3' }), task('c', 2, { parent: 'p' }), task('o', 3, { parent: 'gone' })]);
  const view = await adapter(fakeClickup({}).call, db).project!();
  assert.deepEqual(view.items.map((i) => [i.id, i.parent]).sort(), [['CU-c', 'DEV-3'], ['CU-o', undefined], ['DEV-3', undefined]]);
});

test('a lost scope rejects naming it instead of answering the last stored rows (#1254)', async () => {
  const db = await seeded([task('a', 1)]);
  writeLost({ db, source: ROWS, scope: SCOPE }, 'deleted');
  await assert.rejects(adapter(fakeClickup({}).call, db).project!(), /901/);
});
