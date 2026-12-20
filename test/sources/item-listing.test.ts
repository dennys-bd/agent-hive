import assert from 'node:assert/strict';
import { test } from 'node:test';
import { facetsOf, issueReader, type StoredRow, withTaskProps } from '../../src/sources/item-listing.js';
import type { Item, SourceTaskProps } from '../../src/types.js';
import { FIXED } from '../fakes.js';

const STORED: StoredRow = {
  item: {
    source: 'x:1', nodeId: 'a', scope: 's', key: 'A-1', updatedAt: '2026-12-01T10:00:00.000Z', valuesSig: '[]',
    parentId: null, parentKey: null, parentTitle: null, contentId: null,
    data: { title: 'Ship it', assignees: ['Ana Lima', 3], labels: 'not a list' },
  },
  values: [{ field: 'Status', kind: 'option', value: 'To Do' }, { field: 'Area', kind: 'option', value: 'Core' }, { field: 'Area', kind: 'option', value: 'Web' }],
};
const ITEM: Item = { itemId: 'a', id: 'A-1', title: 'Ship it', body: '', url: 'https://tracker.example/a' };

test('facets leave Status out and join a field of several values; a stored value of the wrong shape is no value (#1247)', () => {
  assert.deepEqual(facetsOf(STORED), { assignees: ['Ana Lima'], labels: [], fields: { Area: 'Core, Web' } });
  assert.deepEqual(['title', 'labels', 'assignee', 'Area', 'Nope'].map(issueReader(STORED)), [['Ship it'], [], ['Ana Lima'], ['Core', 'Web'], []]);
});

test('the task properties come from the defaults, then from a matching rule, whose null entry is a value (#1247)', () => {
  assert.deepEqual(withTaskProps(ITEM, STORED, FIXED), { ...ITEM, autoOnEntry: true, entry: { flow: 'main' } });
  const ruled: SourceTaskProps = { ...FIXED, rules: [{ field: 'Area', op: 'equals', value: 'Web', set: { workspace: 'site', auto: false, entry: null } }] };
  assert.deepEqual(withTaskProps(ITEM, STORED, ruled), { ...ITEM, workspaceHint: 'site', autoOnEntry: false, entry: null });
});
