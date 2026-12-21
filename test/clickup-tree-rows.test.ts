import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchRows, treeRows } from '../src/ui/lib/clickup-tree-rows.js';
import type { ClickupScopeEntry } from '../src/types.js';

const SPACES: ClickupScopeEntry[] = [{ name: 'Produto', path: { space: '701', folders: [] } }, { name: 'Marketing', path: { space: '702', folders: [] } }];
// The subfolder answers before its parent and the folderless List before both: the paths give the nesting, and siblings keep the route's order
const TREE: ClickupScopeEntry[] = [
  { name: 'Ideias', path: { space: '701', folders: [], list: '902' } },
  { name: 'Q3', path: { space: '701', folders: ['801', '802'] } },
  { name: 'Sprints', path: { space: '701', folders: ['801'] } },
  { name: 'Sprint 12', path: { space: '701', folders: ['801'], list: '901' } },
];
const names = (rows: ReturnType<typeof treeRows>): string[] => rows.map((r) => `${r.level}:${r.kind}:${r.entry.name}`);

test('treeRows lists the Spaces, and an open Space\'s tree depth first by its paths (#1249)', () => {
  assert.deepEqual(names(treeRows(SPACES, { 701: TREE }, new Set())), ['1:space:Produto', '1:space:Marketing']);
  assert.deepEqual(names(treeRows(SPACES, { 701: TREE }, new Set(['701']))),
    ['1:space:Produto', '2:list:Ideias', '2:folder:Sprints', '3:folder:Q3', '3:list:Sprint 12', '1:space:Marketing']);
  assert.equal(treeRows(SPACES, {}, new Set(['702']))[1].key, 'space:702');
});

test('matchRows keeps the names holding the text, case ignored (#1249)', () => {
  const all = treeRows(SPACES, { 701: TREE }, new Set(['701', '702']));
  assert.deepEqual(matchRows(all, 'sprint').map((r) => r.entry.name), ['Sprints', 'Sprint 12']);
  assert.deepEqual(matchRows(all, '  MARK ').map((r) => r.entry.name), ['Marketing']);
});
