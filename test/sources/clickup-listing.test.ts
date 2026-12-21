import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import { columnsOf, isListed, taskOf } from '../../src/sources/clickup-listing.js';
import type { ClickupTask } from '../../src/sources/clickup-queries.js';
import { NO_OTHERS, type OtherOf } from '../../src/sources/clickup-relations.js';
import type { FilterRule, SourceTaskProps } from '../../src/types.js';
import { CLICKUP_ENTRY, FIXED } from '../fakes.js';
import { dependency, iso, task, TEAM } from './clickup-fakes.js';

const COLUMNS = columnsOf([{ column: 'To Do', by: 'fila' }, { column: 'In Progress', by: 'fila' }]);
const rows = (extra: ClickupTask = {}) => clickupItemOf(`clickup:${TEAM}:7`, 'list:901', task('abc1', 1, extra));
const inStatus = (status: string): ClickupTask => ({ status: { status, type: 'custom', orderindex: 0 } });

test('a stored task is its task: the id as itemId, CU-<id> or the custom id as id, its url, its facets, and no tree (#1247)', () => {
  assert.deepEqual(taskOf(rows(), CLICKUP_ENTRY, COLUMNS, NO_OTHERS), {
    column: 'To Do',
    item: {
      itemId: 'abc1', id: 'CU-abc1', title: 'Task abc1', body: 'Body abc1', url: 'https://app.clickup.com/t/abc1', createdAt: iso(0), blockers: { blockedBy: [], blocking: [] }, relations: [],
      facets: { assignees: ['Ana Lima'], labels: ['api'], fields: { List: 'Sprint', Folder: 'Web' } }, autoOnEntry: true, entry: { flow: 'main' },
    },
  });
  const custom = taskOf(rows({ custom_id: 'WEB-7' }), CLICKUP_ENTRY, COLUMNS, NO_OTHERS).item;
  assert.deepEqual([custom.itemId, custom.id, custom.url], ['abc1', 'WEB-7', 'https://app.clickup.com/t/abc1']);
});


test('a ClickUp task lists its linked tasks as relations, [] with none, and a link never blocks (#1257)', () => {
  const otherOf: OtherOf = (id) => (id === 'b' ? { key: 'WEB-7', title: 'Task b', isDone: false } : undefined);
  const { item } = taskOf(rows({ linked_tasks: [{ task_id: 'abc1', link_id: 'b' }, { task_id: 'z', link_id: 'abc1' }] }), CLICKUP_ENTRY, COLUMNS, otherOf);
  assert.deepEqual(item.relations, [
    { id: 'WEB-7', title: 'Task b', state: 'open', type: 'linked', direction: 'outward', phrase: 'linked to' },
    { id: 'CU-z', title: '', state: 'open', type: 'linked', direction: 'outward', phrase: 'linked to' },
  ]);
  assert.deepEqual([item.blockers, item.blockedBy], [{ blockedBy: [], blocking: [] }, undefined]);
  assert.deepEqual(taskOf(rows(), CLICKUP_ENTRY, COLUMNS, NO_OTHERS).item.relations, []);
});

test('the task properties of a ClickUp task come from its source\'s rules (#1247)', () => {
  const taskProps: SourceTaskProps = { ...FIXED, rules: [{ field: 'List', op: 'equals', value: 'Sprint', set: { workspace: 'site', auto: false, entry: null } }] };
  const { item } = taskOf(rows(), { taskProps }, COLUMNS, NO_OTHERS);
  assert.deepEqual([item.workspaceHint, item.autoOnEntry, item.entry], ['site', false, null]);
});

test('a status in another case answers the config\'s spelling, an uncited one its own (#1247)', () => {
  assert.equal(taskOf(rows(inStatus('IN PROGRESS')), CLICKUP_ENTRY, COLUMNS, NO_OTHERS).column, 'In Progress');
  assert.equal(taskOf(rows(inStatus('on hold')), CLICKUP_ENTRY, COLUMNS, NO_OTHERS).column, 'on hold');
});

test('isListed needs a cited column and the filter, @me as the stored name (#1247)', () => {
  const mine: FilterRule[] = [{ field: 'assignee', op: 'any', values: ['@me'] }];
  const listed = taskOf(rows(), CLICKUP_ENTRY, COLUMNS, NO_OTHERS);
  assert.equal(isListed(listed, { filter: [] }, COLUMNS, undefined), true);
  assert.equal(isListed(taskOf(rows(inStatus('done')), CLICKUP_ENTRY, COLUMNS, NO_OTHERS), { filter: [] }, COLUMNS, undefined), false);
  assert.equal(isListed(listed, { filter: mine }, COLUMNS, 'Ana Lima'), true);
  assert.equal(isListed(listed, { filter: mine }, COLUMNS, undefined), false, 'an unresolved @me never widens the filter');
});

test('a task carries its blockers, and blockedBy only for the open ones (#1255)', () => {
  const waiting = rows({ dependencies: [dependency('abc1', 'b'), dependency('abc1', 'c'), dependency('d', 'abc1')] });
  const otherOf = (isDone: boolean): OtherOf => (id) => ({ key: `CU-${id}`, title: id, isDone: id === 'c' || isDone });
  const { item } = taskOf(waiting, CLICKUP_ENTRY, COLUMNS, otherOf(false));
  assert.deepEqual(item.blockers, {
    blockedBy: [{ id: 'CU-b', title: 'b', state: 'open' }, { id: 'CU-c', title: 'c', state: 'closed' }], blocking: [{ id: 'CU-d', title: 'd', state: 'open' }],
  });
  assert.deepEqual(item.blockedBy, ['CU-b']);
  assert.equal('blockedBy' in taskOf(waiting, CLICKUP_ENTRY, COLUMNS, otherOf(true)).item, false, 'free to start');
});
