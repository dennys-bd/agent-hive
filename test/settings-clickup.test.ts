import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../src/ui/i18n.js';
import {
  type ClickupTree, clickupColumnsUrl, clickupFilterOptionsUrl, clickupProblem, clickupSpacesUrl, clickupSummary, clickupTreeUrl, columnNames, EMPTY_CLICKUP,
  isClickupColumns, listsUnder, nestedProblem, refusalText, type ScopedRow, scopePath, scopeRefusal, scopedRows, takenScopes, withScope,
} from '../src/ui/lib/settings-clickup.js';
import { emptySource } from '../src/ui/lib/settings-form.js';

const SPACES: ClickupTree = [{ name: 'Produto', path: { space: '701', folders: [] } }, { name: 'Marketing', path: { space: '702', folders: [] } }];
// The order is the tree route's (#1248): it may answer a subfolder before its parent, and the path tells the nesting
const TREE: ClickupTree = [
  { name: 'Sprints', path: { space: '701', folders: ['801'] } },
  { name: 'Sprint 12', path: { space: '701', folders: ['801'], list: '901' } },
  { name: 'Q3', path: { space: '701', folders: ['801', '802'] } },
  { name: 'Julho', path: { space: '701', folders: ['801', '802'], list: '903' } },
  { name: 'Ideias', path: { space: '701', folders: [], list: '902' } },
];
const row = (id: string, name: string, scope: ScopedRow['scope'], team = '9001'): ScopedRow => ({ id, name, team, scope });

test('the URLs name the team and the scope by its deepest level (#1249)', () => {
  const chosen = { team: '9001', scope: { space: '701', folders: ['801'] } };
  assert.equal(clickupColumnsUrl(chosen), '/settings/source-columns?type=clickup&team=9001&scope=folder%3A801');
  assert.equal(clickupFilterOptionsUrl(chosen), '/settings/filter-options?type=clickup&team=9001&scope=folder%3A801');
  assert.equal(clickupSpacesUrl('9001'), '/settings/clickup/spaces?team=9001');
  assert.equal(clickupTreeUrl('9001', '701'), '/settings/clickup/tree?team=9001&space=701');
});

test('listsUnder answers a Space\'s Lists, folderless ones included, and a Folder\'s, nested Folders included, in tree order (#1249)', () => {
  assert.deepEqual(listsUnder(TREE, { space: '701', folders: [] }), ['901', '903', '902']);
  assert.deepEqual(listsUnder(TREE, { space: '701', folders: ['801'] }), ['901', '903']);
  assert.deepEqual(listsUnder(TREE, { space: '701', folders: ['801', '802'] }), ['903']);
  assert.deepEqual(listsUnder(TREE, { space: '701', folders: [], list: '902' }), ['902']);
  assert.deepEqual(listsUnder([], { space: '701', folders: [] }), []);
});

test('withScope fixes createList to a List scope and presets the first List of a Space or a Folder, empty while none is known (#1249)', () => {
  const draft = { ...EMPTY_CLICKUP, team: '9001', createList: '999' };
  assert.deepEqual(withScope(draft, TREE[4], TREE), { ...draft, scope: TREE[4].path, createList: '902' });
  assert.deepEqual(withScope(draft, TREE[0], TREE), { ...draft, scope: TREE[0].path, createList: '901' });
  assert.deepEqual(withScope(draft, SPACES[1], []), { ...draft, scope: SPACES[1].path, createList: '' });
});

test('scopePath joins the names from the Space down, an id where no name was read (#1249)', () => {
  assert.equal(scopePath({ space: '701', folders: ['801'], list: '901' }, SPACES, TREE), 'Produto / Sprints / Sprint 12');
  assert.equal(scopePath({ space: '701', folders: ['801'] }, SPACES, []), 'Produto / 801');
});

test('clickupProblem names the first empty key with the source (#1249)', () => {
  setLanguage('en');
  const team = { ...EMPTY_CLICKUP, team: '9001' };
  const scoped = { ...team, scope: { space: '701', folders: [] } };
  assert.equal(clickupProblem('sprint', EMPTY_CLICKUP), t('settings.error.clickup.team', { source: 'sprint' }));
  assert.equal(clickupProblem('sprint', team), t('settings.error.clickup.scope', { source: 'sprint' }));
  assert.equal(clickupProblem('sprint', scoped), t('settings.error.clickup.createList', { source: 'sprint' }));
  assert.equal(clickupProblem('sprint', { ...scoped, createList: '901' }), undefined);
});

test('scopeRefusal answers inside and contains with the paths and the other sources, nothing for the same scope or for the row itself (#1249)', () => {
  const board = row('r1', 'board', { space: '701', folders: [] });
  const ideas = row('r2', 'ideas', { space: '701', folders: [], list: '902' });
  const sprint = row('r3', 'sprint', { space: '701', folders: ['801'], list: '901' });
  const spaces = { 9001: SPACES };
  const trees = { '9001:701': TREE };
  assert.deepEqual(scopeRefusal(row('', '', { space: '701', folders: ['801'] }), [board], spaces, trees), { relation: 'inside', paths: ['Produto'], sources: ['board'] });
  assert.deepEqual(scopeRefusal(row('', '', { space: '701', folders: [] }), [ideas, sprint], spaces, trees),
    { relation: 'contains', paths: ['Produto / Ideias', 'Produto / Sprints / Sprint 12'], sources: ['ideas', 'sprint'] });
  assert.equal(scopeRefusal(row('', '', { space: '701', folders: [] }), [board], spaces, trees), undefined);
  assert.equal(scopeRefusal(board, [board, row('r4', 'other', board.scope, '9002')], spaces, trees), undefined);
  setLanguage('pt');
  assert.equal(refusalText({ relation: 'inside', paths: ['Produto'], sources: ['board'] }), t('settings.source.clickup.inside', { path: 'Produto', source: 'board' }));
  assert.equal(refusalText({ relation: 'contains', paths: ['A', 'B'], sources: ['x', 'y'] }), t('settings.source.clickup.containsMany', { path: 'A e B', source: 'x e y' }));
});

test('the rows with a scope, their tags and the save\'s nesting problem (#1249)', () => {
  setLanguage('en');
  const github = { ...emptySource('hive'), id: 'g', name: 'board' };
  const outer = { ...emptySource('hive'), id: 'a', name: ' outer ', type: 'clickup' as const, clickup: { ...EMPTY_CLICKUP, team: '9001', scope: { space: '701', folders: [] }, createList: '902' } };
  const inner = { ...outer, id: 'b', name: 'inner', clickup: { ...outer.clickup, scope: { space: '701', folders: [], list: '902' } } };
  assert.deepEqual(scopedRows([github, outer]), [{ id: 'a', name: 'outer', team: '9001', scope: { space: '701', folders: [] } }]);
  assert.deepEqual(takenScopes(scopedRows([outer, inner]), 'b'), { 'space:701': 'outer' });
  assert.equal(nestedProblem([github, outer]), undefined);
  assert.equal(nestedProblem([outer, inner]), t('settings.error.clickup.nested', { source: 'inner', outer: 'outer' }));
});

test('columnNames maps both answer shapes; only typed columns are ClickUp\'s (#1249)', () => {
  const typed = [{ name: 'to do', type: 'open' }, { name: 'done', type: 'closed' }];
  assert.deepEqual(columnNames(['Ready', 'Done']), ['Ready', 'Done']);
  assert.deepEqual(columnNames(typed), ['to do', 'done']);
  assert.deepEqual(columnNames({}), []);
  assert.equal(isClickupColumns(typed), true);
  assert.equal(isClickupColumns(['Ready']), false);
});

test('clickupSummary is the ClickUp workspace and path once the Spaces are read (#1249)', () => {
  const draft = { ...EMPTY_CLICKUP, team: '9001', scope: { space: '701', folders: ['801'] }, createList: '901' };
  assert.equal(clickupSummary(draft, 'Acme', SPACES, TREE), 'Acme · Produto / Sprints');
  assert.equal(clickupSummary(draft, undefined, SPACES, TREE), '9001 · Produto / Sprints');
  assert.equal(clickupSummary(draft, 'Acme', [], []), undefined);
  assert.equal(clickupSummary({ ...draft, scope: { space: '', folders: [] } }, 'Acme', SPACES, TREE), 'Acme'); // a new team, no scope yet
});

test('every new error and refusal string exists in both languages (#1249)', () => {
  const keys = [
    'settings.error.clickup.team', 'settings.error.clickup.scope', 'settings.error.clickup.createList', 'settings.error.clickup.nested',
    'settings.source.clickup.inside', 'settings.source.clickup.contains', 'settings.source.clickup.containsMany', 'settings.source.clickup.and',
  ] as const;
  for (const language of ['en', 'pt'] as const) {
    setLanguage(language);
    for (const key of keys) assert.notEqual(t(key), key, `${language}: ${key}`);
  }
});
