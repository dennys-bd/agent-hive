import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClickupCredential } from '../../src/credentials.js';
import { openReadModel } from '../../src/read-model/db.js';
import { createClickupSource } from '../../src/sources/clickup.js';
import { type ClickupSourceConfig, columnsOf, listedTasks, listedWithTree } from '../../src/sources/clickup-listing.js';
import type { ClickupCall, ClickupTask } from '../../src/sources/clickup-queries.js';
import type { RowsStore } from '../../src/sources/clickup-relations.js';
import { passScope } from '../../src/sources/clickup-sync.js';
import type { Citation } from '../../src/tasks.js';
import type { FilterRule, Source, SourceItem } from '../../src/types.js';
import { CLICKUP_ENTRY } from '../fakes.js';
import { fakeClickup, fakeClickupApi, page, task, TASKS, TEAM } from './clickup-fakes.js';

// #1258: a ClickUp scope's tree from the parent the sync stores, by the source's subtasks toggle and its epics keys
const ROWS = `clickup:${TEAM}:7`;
const COLUMNS = columnsOf([{ column: 'To Do', by: 'fila' }, { column: 'In Progress', by: 'fila' }]);
const STATUSES = [
  { status: 'to do', type: 'open', orderindex: 0 }, { status: 'in progress', type: 'custom', orderindex: 1 },
  { status: 'complete', type: 'done', orderindex: 2 }, { status: 'closed', type: 'closed', orderindex: 3 },
];
const LIST = { id: '901', name: 'Sprint', deleted: false, archived: false, space: { id: '701' }, statuses: STATUSES };
const API: FilterRule[] = [{ field: 'label', op: 'any', values: ['api'] }];
const under = (parent: string): ClickupTask => ({ parent });
const inStatus = (status: string, type: string): ClickupTask => ({ status: { status, type, orderindex: 0 } });

/** The rows a pass over List 901 leaves, as the adapter reads them. */
async function storeOf(tasks: ClickupTask[]): Promise<RowsStore> {
  const { db } = await openReadModel(':memory:');
  const { call } = fakeClickup({ '/v2/list/901': [LIST], [TASKS]: [page(tasks)] });
  await passScope({ call, db, source: ROWS, team: TEAM, scope: { kind: 'list', id: '901' } });
  return { db, source: ROWS, scope: 'list:901' };
}
const config = (extra: Partial<ClickupSourceConfig> = {}): ClickupSourceConfig => ({ ...CLICKUP_ENTRY, ...extra });
const links = (tasks: SourceItem[]) => tasks.map(({ item: { id, parent, children, closedChildren, epic } }) => ({ id, parent, children, closedChildren, epic }));
const byId = <T extends { id: string }>(rows: T[]): T[] => [...rows].sort((x, y) => x.id.localeCompare(y.id));
// a > b > c, each a ClickUp subtask of the one before
const three = (): ClickupTask[] => [task('a', 1), task('b', 2, under('a')), task('c', 3, under('b'))];

test('with subtasks on, a task, its subtask and that subtask\'s subtask list as three levels, each child after its parent (#1258)', async () => {
  const store = await storeOf([task('c', 3, under('b')), task('a', 1), task('b', 2, under('a'))]);
  assert.deepEqual(links(listedTasks(store, config(), COLUMNS)), [
    { id: 'CU-a', parent: undefined, children: ['b'], closedChildren: undefined, epic: undefined },
    { id: 'CU-b', parent: 'a', children: ['c'], closedChildren: undefined, epic: undefined },
    { id: 'CU-c', parent: 'b', children: undefined, closedChildren: undefined, epic: undefined },
  ]);
});

test('with subtasks off every task and subtask is a root, and epics: hide takes nothing off (#1258)', async () => {
  const tasks = listedTasks(await storeOf(three()), config({ subtasks: false, epics: 'hide' }), COLUMNS);
  assert.deepEqual(byId(links(tasks)), [
    { id: 'CU-a', parent: undefined, children: undefined, closedChildren: undefined, epic: undefined },
    { id: 'CU-b', parent: undefined, children: undefined, closedChildren: undefined, epic: undefined },
    { id: 'CU-c', parent: undefined, children: undefined, closedChildren: undefined, epic: undefined },
  ]);
});

test('a child of status type done or closed is in closedChildren, one of type custom is not (#1258)', async () => {
  const store = await storeOf([
    task('a', 1), task('b', 2, { ...under('a'), ...inStatus('complete', 'done') }), task('c', 3, { ...under('a'), ...inStatus('closed', 'closed') }),
    task('d', 4, { ...under('a'), ...inStatus('in progress', 'custom') }),
  ]);
  const parent = listedTasks(store, config(), COLUMNS).find((t) => t.item.id === 'CU-a');
  assert.deepEqual([...(parent?.item.children ?? [])].sort(), ['b', 'c', 'd']);
  assert.deepEqual([...(parent?.item.closedChildren ?? [])].sort(), ['b', 'c']);
});

test('a parent with no stored row (archived, in another scope) leaves its child a root (#1258)', async () => {
  const tasks = listedTasks(await storeOf([task('b', 2, under('gone'))]), config(), COLUMNS);
  assert.deepEqual(links(tasks), [{ id: 'CU-b', parent: undefined, children: undefined, closedChildren: undefined, epic: undefined }]);
});

test('a parent the filter drops keeps its child\'s link and is a tree member with reason filter (#1258)', async () => {
  const store = await storeOf([task('a', 1, { tags: [] }), task('b', 2, under('a')), task('c', 3, under('b'))]);
  const { tasks, tree } = listedWithTree(store, config({ filter: API }), COLUMNS, undefined);
  assert.deepEqual(tasks.map((t) => [t.item.id, t.item.parent]), [['CU-b', 'a'], ['CU-c', 'b']]);
  assert.deepEqual(tree, {
    members: [{ itemId: 'a', id: 'CU-a', title: 'Task a', url: 'https://app.clickup.com/t/a', closed: false, reason: 'filter', status: 'To Do' }],
    children: { a: ['b'], b: ['c'] },
  });
});

test('a parent in an uncited status is a closed member with reason listing when its type is done (#1258)', async () => {
  const store = await storeOf([task('a', 1, inStatus('complete', 'done')), task('b', 2, under('a'))]);
  const { tasks, tree } = listedWithTree(store, config(), COLUMNS, undefined);
  assert.deepEqual(tasks.map((t) => [t.item.id, t.item.parent]), [['CU-b', 'a']]);
  assert.deepEqual(tree.members, [{ itemId: 'a', id: 'CU-a', title: 'Task a', url: 'https://app.clickup.com/t/a', closed: true, reason: 'listing', status: 'complete' }]);
});

test('epics: hide drops every task with children, keeps the rest as tasks and answers no members (#1258)', async () => {
  const { tasks, tree } = listedWithTree(await storeOf(three()), config({ epics: 'hide' }), COLUMNS, undefined);
  assert.deepEqual(tasks.map((t) => [t.item.id, t.item.parent]), [['CU-c', 'b']]);
  assert.deepEqual(tree, { members: [], children: {} });
});

test('epics: show stamps every task with children, at any level, with epicFollows and switchAt (#1258)', async () => {
  const tasks = listedTasks(await storeOf(three()), config({ epics: 'show' }), COLUMNS);
  const stamp = { follows: CLICKUP_ENTRY.epicFollows, switchAt: CLICKUP_ENTRY.switchAt, deleteActivity: false };
  assert.deepEqual(tasks.map((t) => [t.item.id, t.item.epic]), [['CU-a', stamp], ['CU-b', stamp], ['CU-c', undefined]]);
});

test('a wire cycle lists each of its tasks once and does not hang (#1258)', async () => {
  const tasks = listedTasks(await storeOf([task('x', 1, under('y')), task('y', 2, under('x'))]), config(), COLUMNS);
  assert.deepEqual(tasks.map((t) => t.item.id).sort(), ['CU-x', 'CU-y']);
});

const CRED: ClickupCredential = { token: 'fake-token-1258', userId: '7', name: 'Ana Lima', teamName: 'Acme' };
const CITED: Citation[] = [{ column: 'To Do', by: 'fila' }, { column: 'In Progress', by: 'fila' }];
const adapter = (store: RowsStore, call: ClickupCall = fakeClickupApi().call, extra: Partial<ClickupSourceConfig> = {}): Source =>
  createClickupSource(config(extra), CITED, { call, credential: async () => CRED, renewName: async () => {}, items: { db: store.db } });

test('tree() answers nothing before the first listing, then the members it left out (#1258)', async () => {
  const source = adapter(await storeOf([task('a', 1, { tags: [] }), task('b', 2, under('a'))]), undefined, { filter: API });
  assert.equal(source.tree?.(), undefined);
  assert.deepEqual((await source.listItems()).map((t) => [t.item.id, t.item.parent]), [['CU-b', 'a']]);
  assert.deepEqual(source.tree?.(), {
    members: [{ itemId: 'a', id: 'CU-a', title: 'Task a', url: 'https://app.clickup.com/t/a', closed: false, reason: 'filter', status: 'To Do' }],
    children: { a: ['b'] },
  });
  const hidden = adapter(await storeOf([task('a', 1), task('b', 2, under('a'))]), undefined, { epics: 'hide' });
  await hidden.listItems();
  assert.deepEqual(hidden.tree?.(), { members: [], children: {} }, 'epics: hide answers no members');
});

test('item() of a subtask answers the links the listing gives it; a parent epics: hide takes off reads as filter (#1258)', async () => {
  const store = await storeOf(three());
  const { call } = fakeClickupApi({ 'GET /v2/task/b': [task('b', 2, under('a')), task('b', 2, under('a'))] });
  const listed = (await adapter(store).listItems()).find((t) => t.item.itemId === 'b');
  const read = await adapter(store, call).item('b', '');
  assert.equal(read.reason, 'listing');
  assert.deepEqual('entry' in read ? read.entry.item : undefined, listed?.item);
  assert.deepEqual('entry' in read ? [read.entry.item.parent, read.entry.item.children] : undefined, ['a', ['c']]);
  assert.equal((await adapter(store, call, { epics: 'hide' }).item('b', '')).reason, 'filter');
});

test('stored() carries the tree links at boot (#1258)', async () => {
  const stored = await adapter(await storeOf(three())).stored?.();
  assert.deepEqual(stored?.map((t) => [t.item.id, t.item.parent]), [['CU-a', undefined], ['CU-b', 'a'], ['CU-c', 'b']]);
});
