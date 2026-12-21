import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ClickupSurroundings, fieldReads } from '../../src/sources/clickup-field-reads.js';
import { task } from './clickup-fakes.js';

const SP = 'America/Sao_Paulo';
const AROUND = { statuses: [{ name: 'to do', type: 'open' as const }, { name: 'done', type: 'closed' as const }], members: [{ id: '1', name: 'Ana Lima' }, { id: '2', name: 'Bia Reis' }], tags: ['api', 'web', 'a/b'] };
const custom = (name: string, type: string, value?: unknown) => ({ id: `f-${name}`, name, type, type_config: {}, ...(value === undefined ? {} : { value }) });
const fieldsOf = (extra: Record<string, unknown> = {}, around: ClickupSurroundings = AROUND) => fieldReads(task('a', 1, extra), around, SP).map((r) => r.field);

test('the built-in fields come first, in the panel\'s order, then each custom field (#1253)', () => {
  const fields = fieldsOf({ priority: { priority: 'high' }, due_date: String(Date.UTC(2026, 11, 25, 18)), due_date_time: true, custom_fields: [custom('Points', 'number', '3')] });
  assert.deepEqual(fields, [
    { name: 'Status', type: 'singleSelect', value: 'to do', options: ['to do', 'done'] },
    { name: 'Tags', type: 'labels', value: ['api'], options: ['api', 'web'] },
    { name: 'Assignees', type: 'assignees', value: ['Ana Lima'], options: ['Ana Lima', 'Bia Reis'] },
    { name: 'Priority', type: 'singleSelect', value: 'high', options: ['urgent', 'high', 'normal', 'low'] },
    { name: 'Due date', type: 'datetime', value: '2026-12-25T18:00:00.000Z', isTimeOptional: true },
    { name: 'List', type: 'other', value: 'Sprint', readOnly: true },
    { name: 'Folder', type: 'other', value: 'Web', readOnly: true },
    { name: 'Points', type: 'number', value: 3 },
  ]);
});

test('a due date without a time is a day; none is null (#1253)', () => {
  assert.equal(fieldsOf({ due_date: String(Date.UTC(2026, 11, 25, 15)), due_date_time: false })[4].value, '2026-12-25');
  assert.equal(fieldsOf()[4].value, null);
});

test('members or tags ClickUp refused leave their field read-only (#1253)', () => {
  const fields = fieldsOf({}, { statuses: AROUND.statuses });
  assert.deepEqual(fields[1], { name: 'Tags', type: 'labels', value: ['api'], readOnly: true });
  assert.deepEqual(fields[2], { name: 'Assignees', type: 'assignees', value: ['Ana Lima'], readOnly: true });
});

test('a custom field sharing a built-in name, two sharing one, and an unset type the panel does not write (#1253)', () => {
  const reads = fieldReads(task('a', 1, { custom_fields: [custom('Priority', 'short_text', 'x'), custom('Size', 'number', 1), custom('Size', 'number', 2), custom('Mood', 'emoji'), custom('Seen', 'emoji', 3)] }), AROUND, SP);
  assert.deepEqual(reads.slice(7).map((r) => [r.field, r.write.kind]), [
    [{ name: 'Priority', type: 'text', value: 'x', readOnly: true }, 'none'],
    [{ name: 'Size', type: 'number', value: 1, readOnly: true }, 'none'],
    [{ name: 'Size', type: 'number', value: 2, readOnly: true }, 'none'],
    [{ name: 'Seen', type: 'other', value: '3', readOnly: true }, 'none'],
  ]);
  assert.equal(reads.find((r) => r.field.name === 'Priority')?.write.kind, 'priority', 'the built-in one wins');
});

test('a hidden folder has no name, and a status the List lacks is still an option (#1253)', () => {
  const fields = fieldsOf({ folder: { id: '801', name: 'hidden', hidden: true }, status: { status: 'blocked', type: 'custom' } });
  assert.equal(fields[6].value, null);
  assert.deepEqual(fields[0].options, ['to do', 'done', 'blocked']);
});

test('a Space tag with "/" is not offered, unless the task has it (#1253)', () => {
  assert.deepEqual(fieldsOf()[1].options, ['api', 'web']);
  assert.deepEqual(fieldsOf({ tags: [{ name: 'a/b' }] })[1].options, ['api', 'web', 'a/b']);
});
