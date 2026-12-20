import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WireError } from '../../src/read-model/normalize.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import type { ClickupScope } from '../../src/sources/clickup-queries.js';
import {
  fieldsOfTask, isInScope, readFolderlessLists, readFolders, readListFields, readListStatuses, readLiveScope, readMembers, readOwnScope, readScope, readScopeLists,
  readScopeParts, readScopeStatuses, readSpaces, readTags,
} from '../../src/sources/clickup-structure.js';
import { fakeClickup, task, TEAM } from './clickup-fakes.js';

const status = (name: string, type: string, orderindex: number) => ({ status: name, type, orderindex });
const DEFAULTS = [status('to do', 'open', 0), status('complete', 'closed', 1)];
const list = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `List ${id}`, override_statuses: false, ...extra });
const SPACE: ClickupScope = { kind: 'space', id: '701' };
const FOLDER: ClickupScope = { kind: 'folder', id: '801' };
// As probed: a subfolder comes in the flat array, before its parent here; nested Lists carry statuses, folderless ones do not
const FOLDERS = { folders: [
  { id: '802', name: 'Sub', parent_folder: '801', statuses: [], lists: [list('3', { statuses: [status('review', 'custom', 1), ...DEFAULTS] })] },
  { id: '801', name: 'Web', statuses: [], lists: [list('1', { override_statuses: true, statuses: [status('To Do', 'open', 0), status('shipped', 'done', 1)] })] },
  { id: '803', name: 'Other', statuses: [], lists: [list('2', { statuses: [status('only here', 'custom', 0)] })] },
] };
const LOOSE = { lists: [list('4'), list('5', { override_statuses: true })] };

test('a scope of each kind reads live, deleted or archived, with its Space and its statuses', async () => {
  const { call } = fakeClickup({
    '/v2/space/701': [{ id: '701', name: 'Product', archived: false, statuses: DEFAULTS }],
    '/v2/folder/801': [{ id: '801', name: 'Web', deleted: true, archived: false, space: { id: '701' }, statuses: DEFAULTS }],
    '/v2/list/901': [{ id: '901', name: 'Sprint', deleted: false, archived: true, space: { id: '701' }, statuses: DEFAULTS }],
  });
  const statuses = [{ name: 'to do', type: 'open' }, { name: 'complete', type: 'closed' }];
  assert.deepEqual(await readScope(call, SPACE), { state: 'live', name: 'Product', spaceId: '701', statuses });
  assert.deepEqual(await readScope(call, FOLDER), { state: 'deleted', name: 'Web', spaceId: '701', statuses });
  assert.deepEqual(await readScope(call, { kind: 'list', id: '901' }), { state: 'archived', name: 'Sprint', spaceId: '701', statuses });
});

test('a Space that answers 404 is deleted; a scope out of reach and a rate limit reach the caller', async () => {
  const unreachable = new ClickupHttpError(401, 'OAUTH_027');
  const limited = new SourceRateLimitError('2026-12-01T11:00:00.000Z');
  const { call } = fakeClickup({ '/v2/space/701': [new ClickupHttpError(404, 'PROJ_006'), unreachable, limited] });
  assert.deepEqual(await readScope(call, SPACE), { state: 'deleted', name: '', spaceId: '', statuses: [] });
  await assert.rejects(readScope(call, SPACE), (err) => err === unreachable);
  await assert.rejects(readScope(call, SPACE), (err) => err === limited);
});

test('one List answers its statuses in order, whatever order ClickUp answers', async () => {
  const { call } = fakeClickup({ '/v2/list/901': [{ id: '901', statuses: [
    status('closed', 'closed', 0), status('second', 'custom', 2), status('done', 'done', 0), status('first', 'custom', 1), status('', 'custom', 3), status('odd', 'future', 9), status('open', 'open', 0),
  ] }] });
  assert.deepEqual(await readListStatuses(call, '901'), [
    { name: 'open', type: 'open' }, { name: 'first', type: 'custom' }, { name: 'second', type: 'custom' }, { name: 'odd', type: 'custom' },
    { name: 'done', type: 'done' }, { name: 'closed', type: 'closed' },
  ]);
});

const live = (statuses: { name: string; type: 'open' | 'closed' }[]) => ({ state: 'live' as const, name: '', spaceId: '701', statuses });
const SPACE_STATUSES = [{ name: 'backlog', type: 'open' as const }];

test('a Space\'s union covers Folders, subfolders and folderless Lists, and reads alone only a folderless List that overrides', async () => {
  const { call, paths } = fakeClickup({
    '/v2/space/701/folder': [FOLDERS], '/v2/space/701/list': [LOOSE], '/v2/list/5': [{ id: '5', statuses: [status('SHIPPED', 'closed', 0), status('own', 'custom', 0)] }],
  });
  assert.deepEqual(await readScopeStatuses(call, SPACE, live(SPACE_STATUSES)), [
    { name: 'to do', type: 'open' }, { name: 'backlog', type: 'open' },
    { name: 'review', type: 'custom' }, { name: 'only here', type: 'custom' }, { name: 'own', type: 'custom' },
    { name: 'shipped', type: 'done' }, { name: 'complete', type: 'closed' },
  ], 'the first List\'s spelling and type win, without regard to case');
  assert.deepEqual(paths, ['/v2/space/701/folder', '/v2/space/701/list', '/v2/list/5']);
});

test('a Folder\'s union covers its subfolders and no other Folder', async () => {
  const { call, paths } = fakeClickup({ '/v2/space/701/folder': [FOLDERS] });
  const names = (await readScopeStatuses(call, FOLDER, live([]))).map((s) => s.name);
  assert.deepEqual(names, ['to do', 'review', 'shipped', 'complete']);
  assert.equal(paths.length, 1);
});

test('a List\'s union is its own statuses, with no call; a nested List that carries none is read alone', async () => {
  const none = fakeClickup({});
  assert.deepEqual(await readScopeStatuses(none.call, { kind: 'list', id: '901' }, live(SPACE_STATUSES)), SPACE_STATUSES);
  const { call } = fakeClickup({ '/v2/space/701/folder': [{ folders: [{ id: '801', name: 'Web', lists: [list('1')] }] }], '/v2/list/1': [{ id: '1', statuses: DEFAULTS }] });
  assert.deepEqual((await readScopeStatuses(call, FOLDER, live([]))).map((s) => s.name), ['to do', 'complete']);
});

test('Folders that name each other as parent do not hang the union', async () => {
  const folders = [{ id: '1', name: 'A', parent_folder: '2', lists: [] }, { id: '2', name: 'B', parent_folder: '1', lists: [] }];
  const { call } = fakeClickup({ '/v2/space/701/folder': [{ folders }] });
  assert.deepEqual(await readScopeStatuses(call, FOLDER, live([])), []);
});

test('the Settings reads answer Spaces, Folders with their parent, folderless Lists, members and tags', async () => {
  const { call } = fakeClickup({
    [`/v2/team/${TEAM}/space`]: [{ spaces: [{ id: '701', name: 'Product' }] }],
    '/v2/space/701/folder': [FOLDERS], '/v2/space/701/list': [LOOSE], '/v2/space/701/tag': [{ tags: [{ name: 'api' }, { name: 'web' }] }],
    '/v2/team': [{ teams: [{ id: '1', members: [] }, { id: TEAM, members: [{ user: { id: 7, username: 'Ana Lima' } }, { user: { id: 8, username: null, email: 'bia@example.com' } }, { user: { id: 9 } }] }] }],
  });
  assert.deepEqual(await readSpaces(call, TEAM), [{ id: '701', name: 'Product' }]);
  assert.deepEqual((await readFolders(call, '701')).map((f) => [f.id, f.name, f.parentId, f.lists.map((l) => l.id)]), [['802', 'Sub', '801', ['3']], ['801', 'Web', null, ['1']], ['803', 'Other', null, ['2']]]);
  assert.deepEqual(await readFolderlessLists(call, '701'), [{ id: '4', name: 'List 4', overridesStatuses: false, statuses: null }, { id: '5', name: 'List 5', overridesStatuses: true, statuses: null }]);
  assert.deepEqual(await readTags(call, '701'), ['api', 'web']);
  assert.deepEqual(await readMembers(call, TEAM), [{ id: '7', name: 'Ana Lima' }, { id: '8', name: 'bia@example.com' }]);
});

test('a List\'s fields answer their options, by name for a drop-down and by label for a labels field', async () => {
  const { call } = fakeClickup({ '/v2/list/901/field': [{ fields: [
    { id: 'f1', name: 'Size', type: 'drop_down', type_config: { options: [{ id: 'o1', name: 'S' }, { id: 'o2', name: 'M' }] } },
    { id: 'f2', name: 'Area', type: 'labels', type_config: { options: [{ id: 'l1', label: 'UI' }] } },
    { id: 'f3', name: 'Notes', type: 'text', type_config: {} },
  ] }] });
  assert.deepEqual((await readListFields(call, '901')).map((f) => [f.id, f.name, f.type, f.options]),
    [['f1', 'Size', 'drop_down', ['S', 'M']], ['f2', 'Area', 'labels', ['UI']], ['f3', 'Notes', 'text', null]]);
});

test('an answer of the wrong shape and a team the token does not reach throw a wire error', async () => {
  const { call } = fakeClickup({ '/v2/space/701/folder': [{ folders: 'x' }], '/v2/list/901': [{ id: '901' }], '/v2/team': [{ teams: [] }] });
  await assert.rejects(readFolders(call, '701'), WireError);
  await assert.rejects(readListStatuses(call, '901'), WireError);
  await assert.rejects(readMembers(call, TEAM), WireError);
});

test('the Lists of a scope come with its statuses, for the same requests (#1247)', async () => {
  const none = fakeClickup({});
  assert.deepEqual(await readScopeLists(none.call, { kind: 'list', id: '901' }, live(SPACE_STATUSES)), { listIds: ['901'], statuses: SPACE_STATUSES });
  const folder = fakeClickup({ '/v2/space/701/folder': [FOLDERS] });
  assert.deepEqual((await readScopeLists(folder.call, FOLDER, live([]))).listIds, ['3', '1']);
  assert.equal(folder.paths.length, 1);
  const space = fakeClickup({ '/v2/space/701/folder': [FOLDERS], '/v2/space/701/list': [LOOSE], '/v2/list/5': [{ id: '5', statuses: DEFAULTS }] });
  assert.deepEqual((await readScopeLists(space.call, SPACE, live(SPACE_STATUSES))).listIds, ['3', '1', '2', '4', '5']);
  assert.deepEqual(space.paths, ['/v2/space/701/folder', '/v2/space/701/list', '/v2/list/5']);
});

test('a task is in its own List, Folder and Space; only a Folder that is not its own costs a request (#1247)', async () => {
  const at = { listId: '901', folderId: '802', spaceId: '701' };
  const none = fakeClickup({});
  assert.deepEqual([
    await isInScope(none.call, { kind: 'list', id: '901' }, at), await isInScope(none.call, { kind: 'list', id: '902' }, at),
    await isInScope(none.call, SPACE, at), await isInScope(none.call, { kind: 'space', id: '702' }, at),
    await isInScope(none.call, { kind: 'folder', id: '802' }, at), await isInScope(none.call, FOLDER, { ...at, folderId: null }),
  ], [true, false, true, false, true, false]);
  const { call, paths } = fakeClickup({ '/v2/space/701/folder': [FOLDERS, FOLDERS] });
  assert.equal(await isInScope(call, FOLDER, at), true, 'a subfolder of the scope');
  assert.equal(await isInScope(call, FOLDER, { ...at, folderId: '803' }), false);
  assert.equal(paths.length, 2);
});

test('a List names the Folder it is in, and a folderless one none (#1248)', async () => {
  const at = (folder: unknown) => ({ id: '901', name: 'Sprint', space: { id: '701' }, folder, statuses: [] });
  const { call } = fakeClickup({ '/v2/list/901': [at({ id: '801', name: 'Web', hidden: false }), at({ id: '802', name: 'hidden', hidden: true }), at(undefined)] });
  const scope: ClickupScope = { kind: 'list', id: '901' };
  const reads = [await readScope(call, scope), await readScope(call, scope), await readScope(call, scope)];
  assert.deepEqual(reads.map((r) => r.folderName), ['Web', undefined, undefined]);
  assert.equal('folderName' in reads[1], false);
});

test('the parts of a scope are its Folders and its folderless Lists, with no status read (#1248)', async () => {
  const space = fakeClickup({ '/v2/space/701/folder': [FOLDERS], '/v2/space/701/list': [LOOSE] });
  const whole = await readScopeParts(space.call, SPACE, '701');
  assert.deepEqual([whole.folders.map((f) => f.name), whole.folderless.map((l) => l.name)], [['Sub', 'Web', 'Other'], ['List 4', 'List 5']]);
  assert.deepEqual(space.paths, ['/v2/space/701/folder', '/v2/space/701/list'], 'List 5 has statuses of its own, and they are not read');
  const folder = fakeClickup({ '/v2/space/701/folder': [FOLDERS] });
  const inside = await readScopeParts(folder.call, FOLDER, '701');
  assert.deepEqual([inside.folders.map((f) => f.name), inside.folderless], [['Sub', 'Web'], []]);
  assert.deepEqual(await readScopeParts(fakeClickup({}).call, { kind: 'list', id: '901' }, '701'), { folders: [], folderless: [] });
});

test('a scope out of reach is said in the Hive\'s words, and only a live one is read as live (#1248)', async () => {
  const scope: ClickupScope = { kind: 'list', id: '901' };
  const list901 = (extra: Record<string, unknown>) => ({ id: '901', name: 'Sprint', space: { id: '701' }, statuses: [], ...extra });
  const failure = new ClickupHttpError(500);
  const { call } = fakeClickup({ '/v2/list/901': [
    new ClickupHttpError(401, 'OAUTH_027'), failure, list901({ deleted: true }), list901({ deleted: true }), list901({ archived: true }), list901({}),
  ] });
  await assert.rejects(readOwnScope(call, scope), { message: 'ClickUp list 901 cannot be reached: it does not exist, or the connected user has no access to it' });
  await assert.rejects(readOwnScope(call, scope), (err) => err === failure);
  assert.equal((await readOwnScope(call, scope)).state, 'deleted');
  await assert.rejects(readLiveScope(call, scope), { message: 'ClickUp list 901 is deleted' });
  await assert.rejects(readLiveScope(call, scope), { message: 'ClickUp list 901 is archived' });
  assert.equal((await readLiveScope(call, scope)).name, 'Sprint');
});

test('a task names its fields, set or not, with their options; one of the wrong shape is skipped (#1248)', () => {
  const fields = [
    { id: 'f1', name: 'Size', type: 'drop_down', type_config: { options: [{ id: 'o1', name: 'S' }] } },
    { id: 'f2', name: 'Done?', type: 'checkbox', type_config: {}, value: 'true' },
    { id: 'f3', name: 'Notes', type: 'text' }, { id: 'f4', type: 'text' }, { id: 'f5', name: 'Odd' }, 'nope',
  ];
  assert.deepEqual(fieldsOfTask(task('a', 1, { custom_fields: fields })), [
    { name: 'Size', type: 'drop_down', options: ['S'] }, { name: 'Done?', type: 'checkbox', options: ['true', 'false'] }, { name: 'Notes', type: 'text', options: null },
  ]);
  assert.deepEqual(fieldsOfTask(task('b', 1, { custom_fields: null })), []);
});
