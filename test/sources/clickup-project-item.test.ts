import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import { columnsOf, taskOf } from '../../src/sources/clickup-listing.js';
import { clickupProjectItem } from '../../src/sources/clickup-project-item.js';
import { NO_OTHERS } from '../../src/sources/clickup-relations.js';
import { FIXED } from '../fakes.js';
import { iso, task } from './clickup-fakes.js';

const columns = columnsOf([{ column: 'To Do', by: 'fila' }]);
const entryOf = (rows: ReturnType<typeof clickupItemOf>) => taskOf(rows, { taskProps: FIXED }, columns, NO_OTHERS);

test('a stored ClickUp task maps to its project row, with a custom id and without one (#1253)', () => {
  const rows = clickupItemOf('clickup:9001:7', 'list:901', task('a', 5, {
    custom_id: 'WEB-7', priority: { priority: 'high', id: '2' }, custom_fields: [{ id: 'f', name: 'Points', type: 'number', type_config: {}, value: '3' }],
  }));
  assert.deepEqual(clickupProjectItem(rows, entryOf(rows), 'filter'), {
    itemId: 'a', id: 'WEB-7', title: 'Task a', body: 'Body a', url: 'https://app.clickup.com/t/a', status: 'To Do',
    labels: ['api'], assignees: ['Ana Lima'], fields: { List: 'Sprint', Folder: 'Web', Priority: 'high', Points: 3 }, pullRequests: [],
    out: 'filter', createdAt: iso(0), updatedAt: iso(5),
  });
  const plainRows = clickupItemOf('clickup:9001:7', 'list:901', task('b', 1));
  const plain = clickupProjectItem(plainRows, entryOf(plainRows));
  assert.equal(plain.id, 'CU-b');
  assert.equal(plain.out, undefined);
});
