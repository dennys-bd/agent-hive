import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TEXT } from '../../src/field-values.js';
import { WireError } from '../../src/read-model/normalize.js';
import { clickupItemOf, fieldRowsOf, storedKindOf } from '../../src/sources/clickup-item.js';
import { valuesSigOf } from '../../src/sources/item-sync.js';
import { at, iso, task } from './clickup-fakes.js';

const SOURCE = 'clickup:9001:7';
const SCOPE = 'list:901';
const rowsOf = (extra: Record<string, unknown> = {}) => clickupItemOf(SOURCE, SCOPE, task('abc1', 5, extra));
const field = (type: string, value: unknown, type_config: unknown = {}) => ({ id: `f-${type}`, name: 'Custom', type, type_config, value });
// The values of one custom field, past the List and the Folder every task here has
const customOf = (type: string, value: unknown, config?: unknown) => rowsOf({ custom_fields: [field(type, value, config)] }).values.slice(2).map((v) => [v.kind, v.value]);

test('a whole task maps to its row, its data and its values', () => {
  const { item, values } = rowsOf({
    custom_id: 'WEB-7', parent: 'root1', priority: { id: '2', priority: 'high' }, status: { status: 'In Review', type: 'custom' },
    assignees: [{ id: 1, username: 'Ana Lima' }, { id: 2, username: null, email: 'bia@example.com' }], tags: [{ name: 'api' }, { name: 'web' }],
    dependencies: [{ task_id: 'abc1', depends_on: 'zzz9', type: 1 }, { task_id: 'aaa0', depends_on: 'abc1', type: 1 }],
    linked_tasks: [{ task_id: 'abc1', link_id: 'lnk2' }, { task_id: 'lnk1', link_id: 'abc1' }], custom_fields: [field('number', 3)],
  });
  assert.deepEqual(values, [
    { field: 'List', kind: 'option', value: 'Sprint' }, { field: 'Folder', kind: 'option', value: 'Web' }, { field: 'Priority', kind: 'option', value: 'high' },
    { field: 'Custom', kind: 'number', value: '3' },
  ]);
  assert.deepEqual(item, {
    source: SOURCE, nodeId: 'abc1', scope: SCOPE, key: 'WEB-7', updatedAt: iso(5), valuesSig: valuesSigOf(values),
    parentId: 'root1', parentKey: null, parentTitle: null, contentId: null,
    data: {
      title: 'Task abc1', body: 'Body abc1', status: 'In Review', statusType: 'custom', listId: '901', folderId: '801', spaceId: '701',
      assignees: ['Ana Lima', 'bia@example.com'], labels: ['api', 'web'],
      dependencies: [{ taskId: 'aaa0', dependsOn: 'abc1' }, { taskId: 'abc1', dependsOn: 'zzz9' }], linkedIds: ['lnk1', 'lnk2'], createdAt: iso(0),
    },
  });
});

test('a task with no custom id is shown as CU-<id>, and a hidden Folder is no Folder', () => {
  const { item, values } = rowsOf({ folder: { id: '1', name: 'hidden', hidden: true } });
  assert.deepEqual([item.key, item.data.folderId], ['CU-abc1', null]);
  assert.deepEqual(values.map((v) => v.field), ['List']);
});

test('each custom field type gives its kind and its value', () => {
  for (const type of ['short_text', 'text', 'email', 'phone', 'url']) assert.deepEqual(customOf(type, 'some text'), [['text', 'some text']], type);
  assert.deepEqual(customOf('text', 'x'.repeat(MAX_TEXT + 1)), [['text', 'x'.repeat(MAX_TEXT)]]);
  assert.deepEqual([customOf('number', 0), customOf('number', '2.50'), customOf('currency', 7)], [[['number', '0']], [['number', '2.5']], [['number', '7']]]);
  assert.deepEqual(customOf('date', at(9)), [['date', iso(9)]]);
  const sizes = { options: [{ id: 'o1', name: 'S', orderindex: 0 }, { id: 'o2', name: 'M', orderindex: 1 }] };
  assert.deepEqual([customOf('drop_down', 0, sizes), customOf('drop_down', 'o2', sizes)], [[['option', 'S']], [['option', 'M']]], 'by orderindex, 0 included, or by id');
  assert.deepEqual(customOf('labels', ['l2', 'gone', 'l1'], { options: [{ id: 'l1', label: 'UI' }, { id: 'l2', label: 'API' }] }), [['option', 'API'], ['option', 'UI']]);
  assert.deepEqual([customOf('checkbox', 'true'), customOf('checkbox', false)], [[['option', 'true']], [['option', 'false']]]);
  assert.deepEqual(customOf('users', [{ username: 'Ana Lima' }, { email: 'bia@example.com' }]), [['text', 'Ana Lima'], ['text', 'bia@example.com']]);
});

test('an unknown type, an unset field and a value of the wrong shape give no row, and the task is stored', () => {
  for (const [type, value] of [['automatic_progress', { percent: 5 }], ['constructor', 'x'], ['text', null], ['text', ''], ['number', 'many'], ['number', ''], ['date', 'soon'],
    ['drop_down', 9], ['drop_down', undefined], ['labels', 'l1'], ['users', 'Ana'],
    ['drop_down', { toString: 1 }]] as const) {
    assert.deepEqual(customOf(type, value, { options: [{ id: 'o1', name: 'S', orderindex: 0 }] }), [], `${type} ${JSON.stringify(value)}`);
  }
  for (const value of [undefined, null, 'maybe', { toString: 1 }]) {
    assert.deepEqual(customOf('checkbox', value), [['option', 'false']], `checkbox ${JSON.stringify(value)}`); // ClickUp answers false as unset (#1253)
  }
  assert.equal(rowsOf({ custom_fields: 'x', tags: null, assignees: {}, dependencies: [{ task_id: 'abc1' }], linked_tasks: [3] }).item.nodeId, 'abc1');
});

test('a custom field named as a built-in one is left out', () => {
  for (const name of ['Status', 'List', 'Folder', 'Priority']) {
    assert.deepEqual(rowsOf({ custom_fields: [{ ...field('text', 'x'), name }] }).values.map((v) => v.value), ['Sprint', 'Web']);
    assert.equal(storedKindOf({ name, type: 'text' }), undefined);
  }
  assert.deepEqual([storedKindOf({ name: 'Size', type: 'drop_down' }), storedKindOf({ name: 'Where', type: 'location' })], ['option', undefined]);
});

test('dependencies and links answered in another order give an equal row', () => {
  const dependencies = [{ task_id: 'abc1', depends_on: 'b' }, { task_id: 'abc1', depends_on: 'a' }];
  const linked_tasks = [{ task_id: 'abc1', link_id: 'd' }, { task_id: 'abc1', link_id: 'c' }];
  assert.deepEqual(rowsOf({ dependencies, linked_tasks }), rowsOf({ dependencies: [...dependencies].reverse(), linked_tasks: [...linked_tasks].reverse() }));
});

test('a task without an id or a readable date_updated is refused', () => {
  for (const extra of [{ id: undefined }, { id: '' }, { date_updated: null }, { date_updated: 'now' }]) assert.throws(() => rowsOf(extra), WireError);
});

test('the scope\'s fields: Status with the union, the built-in ones, then each known custom field the tasks carry, set or not', () => {
  const tasks = [task('a', 1, { custom_fields: [{ ...field('drop_down', undefined), name: 'Size' }, field('location', 'x')] }), task('b', 1, { custom_fields: [{ ...field('drop_down', 0), name: 'Size' }, { ...field('date', null), name: 'Ship' }] })];
  assert.deepEqual(fieldRowsOf([{ name: 'to do', type: 'open' }, { name: 'done', type: 'closed' }], tasks), [
    { name: 'Status', kind: 'option', options: ['to do', 'done'] }, { name: 'List', kind: 'option', options: null }, { name: 'Folder', kind: 'option', options: null },
    { name: 'Priority', kind: 'option', options: null }, { name: 'Due date', kind: 'date', options: null }, { name: 'Size', kind: 'option', options: null }, { name: 'Ship', kind: 'date', options: null },
  ]);
});

test('the due date is stored as a date field, and a custom field named Due date is not (#1253)', () => {
  const dueMs = String(Date.UTC(2026, 11, 25, 7));
  const values = rowsOf({ due_date: dueMs, custom_fields: [{ ...field('date', dueMs), name: 'Due date' }] }).values;
  assert.deepEqual(values.filter((v) => v.field === 'Due date'), [{ field: 'Due date', kind: 'date', value: '2026-12-25T07:00:00.000Z' }]);
  assert.equal(storedKindOf({ name: 'Due date', type: 'date' }), undefined);
});
