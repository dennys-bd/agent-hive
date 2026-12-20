import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import { columnsOf, isListed, taskOf } from '../../src/sources/clickup-listing.js';
import type { ClickupTask } from '../../src/sources/clickup-queries.js';
import type { FilterRule, SourceTaskProps } from '../../src/types.js';
import { CLICKUP_ENTRY, FIXED } from '../fakes.js';
import { iso, task, TEAM } from './clickup-fakes.js';

const COLUMNS = columnsOf([{ column: 'To Do', by: 'fila' }, { column: 'In Progress', by: 'fila' }]);
const rows = (extra: ClickupTask = {}) => clickupItemOf(`clickup:${TEAM}:7`, 'list:901', task('abc1', 1, extra));
const inStatus = (status: string): ClickupTask => ({ status: { status, type: 'custom', orderindex: 0 } });

test('a stored task is its task: the id as itemId, CU-<id> or the custom id as id, its url, its facets, and no tree or blocker (#1247)', () => {
  assert.deepEqual(taskOf(rows(), CLICKUP_ENTRY, COLUMNS), {
    column: 'To Do',
    item: {
      itemId: 'abc1', id: 'CU-abc1', title: 'Task abc1', body: 'Body abc1', url: 'https://app.clickup.com/t/abc1', createdAt: iso(0),
      facets: { assignees: ['Ana Lima'], labels: ['api'], fields: { List: 'Sprint', Folder: 'Web' } }, autoOnEntry: true, entry: { flow: 'main' },
    },
  });
  const custom = taskOf(rows({ custom_id: 'WEB-7' }), CLICKUP_ENTRY, COLUMNS).item;
  assert.deepEqual([custom.itemId, custom.id, custom.url], ['abc1', 'WEB-7', 'https://app.clickup.com/t/abc1']);
});

test('the task properties of a ClickUp task come from its source\'s rules (#1247)', () => {
  const taskProps: SourceTaskProps = { ...FIXED, rules: [{ field: 'List', op: 'equals', value: 'Sprint', set: { workspace: 'site', auto: false, entry: null } }] };
  const { item } = taskOf(rows(), { taskProps }, COLUMNS);
  assert.deepEqual([item.workspaceHint, item.autoOnEntry, item.entry], ['site', false, null]);
});

test('a status in another case answers the config\'s spelling, an uncited one its own (#1247)', () => {
  assert.equal(taskOf(rows(inStatus('IN PROGRESS')), CLICKUP_ENTRY, COLUMNS).column, 'In Progress');
  assert.equal(taskOf(rows(inStatus('on hold')), CLICKUP_ENTRY, COLUMNS).column, 'on hold');
});

test('isListed needs a cited column and the filter, @me as the stored name (#1247)', () => {
  const mine: FilterRule[] = [{ field: 'assignee', op: 'any', values: ['@me'] }];
  const listed = taskOf(rows(), CLICKUP_ENTRY, COLUMNS);
  assert.equal(isListed(listed, { filter: [] }, COLUMNS, undefined), true);
  assert.equal(isListed(taskOf(rows(inStatus('done')), CLICKUP_ENTRY, COLUMNS), { filter: [] }, COLUMNS, undefined), false);
  assert.equal(isListed(listed, { filter: mine }, COLUMNS, 'Ana Lima'), true);
  assert.equal(isListed(listed, { filter: mine }, COLUMNS, undefined), false, 'an unresolved @me never widens the filter');
});
