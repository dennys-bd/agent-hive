import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scopeColumns, scopeFilterOptions, spaceEntries, treeEntries } from '../../src/sources/clickup-options.js';
import type { ClickupScope } from '../../src/sources/clickup-queries.js';
import { fakeClickup, page, queryOf, task, TASKS, TEAM } from './clickup-fakes.js';

const SPACE: ClickupScope = { kind: 'space', id: '701' };
const status = (name: string, type: string, orderindex = 0) => ({ status: name, type, orderindex });
const list = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `List ${id}`, override_statuses: false, ...extra });
const folder = (id: string, name: string, parent: string | undefined, lists: unknown[] = []) => ({ id, name, ...(parent === undefined ? {} : { parent_folder: parent }), lists });
const field = (name: string, type: string, options?: Record<string, string>[]) => ({ id: `f-${name}`, name, type, type_config: options === undefined ? {} : { options } });
const named = (...names: string[]) => names.map((name) => ({ id: `o-${name}`, name }));
const PRIORITY = { name: 'Priority', options: ['urgent', 'high', 'normal', 'low'] };

// What every filter-options read of the Space asks, with the given Folders and folderless Lists
const spaceOf = (folders: unknown[], lists: unknown[]): Record<string, unknown[]> => ({
  '/v2/space/701': [{ id: '701', name: 'Product', statuses: [status('to do', 'open')] }],
  '/v2/team': [{ teams: [{ id: TEAM, members: [{ user: { id: 7, username: 'Ana Lima' } }, { user: { id: 8, username: 'Bia' } }, { user: { id: 9, username: 'Ana Lima' } }] }] }],
  '/v2/space/701/tag': [{ tags: [{ name: 'api' }, { name: 'web' }] }],
  '/v2/space/701/folder': [{ folders }], '/v2/space/701/list': [{ lists }],
});
const numbered = (count: number): unknown[] => Array.from({ length: count }, (_, i) => list(String(i + 1)));

test('each Space is an entry with its path', async () => {
  const { call } = fakeClickup({ [`/v2/team/${TEAM}/space`]: [{ spaces: [{ id: '701', name: 'Product' }, { id: '702', name: 'Ops' }] }] });
  assert.deepEqual(await spaceEntries(call, TEAM), [{ name: 'Product', path: { space: '701', folders: [] } }, { name: 'Ops', path: { space: '702', folders: [] } }]);
});

test('a Space\'s entries are its Folders, each with its Lists, then the folderless ones, every path from the top Folder down', async () => {
  const { call, paths } = fakeClickup({
    '/v2/space/701/folder': [{ folders: [folder('802', 'Sub', '801', [list('3')]), folder('801', 'Web', undefined, [list('1')])] }],
    '/v2/space/701/list': [{ lists: [list('4')] }],
  });
  assert.deepEqual(await treeEntries(call, '701'), [
    { name: 'Sub', path: { space: '701', folders: ['801', '802'] } }, { name: 'List 3', path: { space: '701', folders: ['801', '802'], list: '3' } },
    { name: 'Web', path: { space: '701', folders: ['801'] } }, { name: 'List 1', path: { space: '701', folders: ['801'], list: '1' } },
    { name: 'List 4', path: { space: '701', folders: [], list: '4' } },
  ]);
  assert.equal(paths.length, 2);
});

test('a Folder whose parent is missing, and two that name each other, are still answered', async () => {
  const folders = [folder('801', 'Orphan', '999'), folder('1', 'A', '2'), folder('2', 'B', '1')];
  const { call } = fakeClickup({ '/v2/space/701/folder': [{ folders }], '/v2/space/701/list': [{ lists: [] }] });
  assert.deepEqual((await treeEntries(call, '701')).map((e) => [e.name, e.path.folders]), [['Orphan', ['801']], ['A', ['2', '1']], ['B', ['1', '2']]]);
});

test('the columns are the union of the scope\'s statuses with their types, the first List\'s type winning', async () => {
  const folders = [folder('801', 'Web', undefined, [list('1', { statuses: [status('Review', 'custom')] }), list('2', { statuses: [status('review', 'done'), status('complete', 'closed')] })])];
  const { call } = fakeClickup({ '/v2/space/701': [{ id: '701', name: 'Product', statuses: [] }], '/v2/space/701/folder': [{ folders }], '/v2/space/701/list': [{ lists: [] }] });
  assert.deepEqual(await scopeColumns(call, SPACE), [{ name: 'Review', type: 'custom' }, { name: 'complete', type: 'closed' }]);
});

test('the filter options join the Lists\' fields by name, each with every option once, and leave out what the sync does not store', async () => {
  const { call, paths } = fakeClickup({
    ...spaceOf([folder('801', 'Web', undefined, [list('1')])], [list('2', { override_statuses: true })]),
    '/v2/list/1/field': [{ fields: [field('Size', 'drop_down', named('S', 'M')), field('Notes', 'text'), field('Done?', 'checkbox'), field('Votes', 'votes')] }],
    '/v2/list/2/field': [{ fields: [
      field('Size', 'drop_down', named('M', 'L')), field('Area', 'labels', [{ id: 'l1', label: 'UI' }]),
      ...['Status', 'List', 'Folder', 'Priority'].map((name) => field(name, 'drop_down', named('x'))),
    ] }],
  });
  assert.deepEqual(await scopeFilterOptions(call, TEAM, SPACE), {
    assignees: ['@me', 'Ana Lima', 'Bia'], labels: ['api', 'web'], milestones: [], repositories: [],
    projectFields: [
      { name: 'List', options: ['List 1', 'List 2'] }, { name: 'Folder', options: ['Web'] }, PRIORITY,
      { name: 'Size', options: ['S', 'M', 'L'] }, { name: 'Notes', options: [] }, { name: 'Done?', options: ['true', 'false'] }, { name: 'Area', options: ['UI'] },
    ],
  });
  assert.ok(!paths.includes('/v2/list/2'), 'its own statuses are no filter option');
});

test('a List scope offers its own name and its Folder\'s, and reads no Folder', async () => {
  const of = (extra: Record<string, unknown>) => ({ id: '901', name: 'Sprint', space: { id: '701' }, statuses: [], ...extra });
  for (const [extra, folders] of [[{ folder: { id: '801', name: 'Web', hidden: false } }, ['Web']], [{ folder: { id: '9', name: 'hidden', hidden: true } }, []]] as const) {
    const { call, paths } = fakeClickup({ ...spaceOf([], []), '/v2/list/901': [of(extra)], '/v2/list/901/field': [{ fields: [] }] });
    const { projectFields } = await scopeFilterOptions(call, TEAM, { kind: 'list', id: '901' });
    assert.deepEqual(projectFields, [{ name: 'List', options: ['Sprint'] }, { name: 'Folder', options: [...folders] }, PRIORITY]);
    assert.ok(!paths.some((p) => p.endsWith('/folder')));
  }
});

test('30 Lists are each read, and the answer is complete', async () => {
  const fields = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`/v2/list/${i + 1}/field`, [{ fields: [field(`F${i + 1}`, 'text')] }]]));
  const { call, paths } = fakeClickup({ ...spaceOf([], numbered(30)), ...fields });
  const options = await scopeFilterOptions(call, TEAM, SPACE);
  assert.equal(options.projectFields.length, 33);
  assert.equal('fieldsIncomplete' in options, false);
  assert.equal(paths.length, 35);
});

test('with more Lists the fields come from at most 10 pages of recent tasks, and the answer says so', async () => {
  const size = field('Size', 'drop_down', named('S'));
  const pages = Array.from({ length: 12 }, (_, i) => page([task(`t${i}`, 1, { custom_fields: [i === 11 ? field('Late', 'text') : size] })], false));
  const { call, paths } = fakeClickup({ ...spaceOf([], numbered(31)), [TASKS]: pages });
  const options = await scopeFilterOptions(call, TEAM, SPACE);
  assert.equal(options.fieldsIncomplete, true);
  assert.deepEqual(options.projectFields.slice(3), [{ name: 'Size', options: ['S'] }]);
  assert.equal(options.projectFields[0].options.length, 31, 'the Lists are all named');
  const read = paths.filter((p) => p.startsWith(`${TASKS}?`));
  assert.equal(read.length, 10);
  assert.equal(queryOf(read[0]).get('order_by'), 'updated');
  assert.ok(!paths.some((p) => p.endsWith('/field')));
});
