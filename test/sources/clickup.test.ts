import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClickupCredential } from '../../src/credentials.js';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { CreateRefusedError } from '../../src/source-create.js';
import { isNotConnected, SourceRateLimitError } from '../../src/source-errors.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { storedOutside } from '../../src/sources/clickup-outside.js';
import type { ClickupCall, ClickupTask } from '../../src/sources/clickup-queries.js';
import { lostReason, passScope } from '../../src/sources/clickup-sync.js';
import { type ClickupSourceConfig, createClickupSource } from '../../src/sources/clickup.js';
import type { Citation } from '../../src/tasks.js';
import type { FilterRule, Source, SourceItem, SourceTaskProps } from '../../src/types.js';
import { CLICKUP_ENTRY, FIXED } from '../fakes.js';
import { at, dependency, fakeClickup, fakeClickupApi, iso, page, task, TASKS, TEAM } from './clickup-fakes.js';

const ROWS = `clickup:${TEAM}:7`;
const KEY = 'list:901';
const CRED: ClickupCredential = { token: 'fake-token-1247', userId: '7', name: 'Ana Lima', teamName: 'Acme' };
const CITED: Citation[] = [{ column: 'To Do', by: 'fila' }, { column: 'In Progress', by: 'fila' }];
const STATUSES = [{ status: 'to do', type: 'open', orderindex: 0 }, { status: 'in progress', type: 'custom', orderindex: 1 }, { status: 'done', type: 'closed', orderindex: 2 }];
const LIST = { id: '901', name: 'Sprint', deleted: false, archived: false, space: { id: '701' }, statuses: STATUSES };
const ME = { user: { id: 7, username: 'Ana Lima', email: 'ana@example.com' } };
const ON_FOLDER = { scope: { space: '701', folders: ['801'] } };
const limited = new SourceRateLimitError('2026-12-01T11:00:00.000Z');
const inStatus = (status: string): ClickupTask => ({ status: { status, type: 'custom', orderindex: 0 } });

/** The read model a pass over List 901 leaves. */
async function seeded(tasks: ClickupTask[]): Promise<ReadModel> {
  const { db } = await openReadModel(':memory:');
  const { call } = fakeClickup({ '/v2/list/901': [LIST], [TASKS]: [page(tasks)] });
  await passScope({ call, db, source: ROWS, team: TEAM, scope: { kind: 'list', id: '901' } });
  return db;
}
const lose = (db: ReadModel, reason: 'archived' | 'deleted'): void => db.setScope(ROWS, KEY, 'lost', { cursor: reason, etag: null, syncedAt: iso(1) });

interface Setup {
  call?: ClickupCall; db?: ReadModel; cred?: ClickupCredential | null; source?: Partial<ClickupSourceConfig>; cited?: Citation[];
  warned?: string[]; renewName?(userId: string, name: string): Promise<void>;
}
const adapter = ({ call = fakeClickupApi().call, db, cred = CRED, source = {}, cited = CITED, warned = [], renewName = async () => {} }: Setup): Source =>
  createClickupSource({ ...CLICKUP_ENTRY, ...source }, cited, {
    call, credential: async () => cred ?? undefined, renewName, log: { warn: (line) => { warned.push(line); } }, ...(db === undefined ? {} : { items: { db } }),
  });
const ids = (tasks: SourceItem[]): string[] => tasks.map((t) => t.item.id);

test('with no credential every read rejects not connected before any call, and stored answers [] (#1247)', async () => {
  const fake = fakeClickupApi();
  const source = adapter({ call: fake.call, db: await seeded([task('a', 1)]), cred: null });
  const runs: Promise<unknown>[] = [
    source.listItems(), source.resolveFields(), source.settingsOptions(), source.item('a', ''), source.setColumn('a', 'To Do'), source.comments?.('a') ?? Promise.resolve(),
    source.findBlockers?.('a', 'x') ?? Promise.resolve(), source.relate?.('a', { action: 'add', kind: 'blockedBy', ref: 'CU-b' }) ?? Promise.resolve(),
    source.create?.({ title: 'x', column: 'To Do', labels: [] }) ?? Promise.resolve(), source.createOptions?.() ?? Promise.resolve(),
    source.createDepth?.('a') ?? Promise.resolve(), source.comment?.('a', 'hi') ?? Promise.resolve(),
    source.setRelation?.('a', { action: 'add', type: 'linked', direction: 'outward', ref: 'CU-b' }) ?? Promise.resolve(),
  ];
  for (const run of runs) await assert.rejects(run, (err: unknown) => isNotConnected(err) && err.source === `clickup:${TEAM}`);
  assert.deepEqual(await source.stored?.(), []);
  assert.deepEqual(fake.sent, []);
});

test('listItems answers the cited, filtered tasks in listing order from the read model alone (#1247)', async () => {
  const db = await seeded([
    task('b', 2, { custom_id: 'WEB-7', ...inStatus('in progress') }), task('a', 1), task('c', 3, inStatus('done')), task('d', 4, { tags: [{ name: 'other' }] }),
  ]);
  const fake = fakeClickupApi();
  const filter: FilterRule[] = [{ field: 'label', op: 'any', values: ['api'] }];
  const taskProps: SourceTaskProps = { ...FIXED, rules: [{ field: 'List', op: 'equals', value: 'Sprint', set: { workspace: 'site' } }] };
  const listed = await adapter({ call: fake.call, db, source: { filter, taskProps } }).listItems();
  assert.deepEqual(listed.map((t) => [t.item.id, t.column]), [['CU-a', 'To Do'], ['WEB-7', 'In Progress']]);
  assert.deepEqual(listed[0].item, {
    itemId: 'a', id: 'CU-a', title: 'Task a', body: 'Body a', url: 'https://app.clickup.com/t/a', createdAt: iso(0), blockers: { blockedBy: [], blocking: [] }, relations: [],
    facets: { assignees: ['Ana Lima'], labels: ['api'], fields: { List: 'Sprint', Folder: 'Web' } }, workspaceHint: 'site', autoOnEntry: true, entry: { flow: 'main' },
  });
  assert.deepEqual(fake.sent, [], 'a listing makes no call to ClickUp');
  assert.deepEqual(await adapter({}).listItems(), [], 'no store: nothing is listed');
});

test('a listed task names its linked tasks from their rows, in one store read (#1257)', async () => {
  const db = await seeded([task('a', 1, { linked_tasks: [{ task_id: 'a', link_id: 'b' }] }), task('b', 2, { custom_id: 'WEB-7' })]);
  const [a] = await adapter({ db }).listItems();
  assert.deepEqual(a.item.relations, [{ id: 'WEB-7', title: 'Task b', state: 'open', type: 'linked', direction: 'outward', phrase: 'linked to' }]);
});

test('@me is the name stored with the credential (#1247)', async () => {
  const db = await seeded([task('a', 1), task('b', 2, { assignees: [{ id: 2, username: 'Bia Reis' }] })]);
  const source = { filter: [{ field: 'assignee', op: 'any', values: ['@me'] }] as FilterRule[] };
  assert.deepEqual(ids(await adapter({ db, source }).listItems()), ['CU-a']);
  assert.deepEqual(ids(await adapter({ db, source, cred: { ...CRED, name: 'Bia Reis' } }).listItems()), ['CU-b']);
});

test('a lost scope rejects listItems naming it; stored still hydrates, without the filter (#1247)', async () => {
  const db = await seeded([task('a', 1), task('c', 3, inStatus('done'))]);
  const source = adapter({ db, source: { filter: [{ field: 'label', op: 'any', values: ['none of them'] }] } });
  lose(db, 'archived');
  await assert.rejects(source.listItems(), { message: 'ClickUp list 901 is archived' });
  lose(db, 'deleted');
  await assert.rejects(source.listItems(), { message: 'ClickUp list 901 is deleted' });
  assert.deepEqual(ids((await source.stored?.()) ?? []), ['CU-a']);
  assert.deepEqual(await adapter({}).stored?.(), []);
});

test('resolveFields refuses two spellings of one column before any call (#1247)', async () => {
  const fake = fakeClickupApi();
  const cited = [{ column: 'In Review', by: 'dev' }, { column: 'in review', by: 'pr' }];
  await assert.rejects(adapter({ call: fake.call, cited }).resolveFields(), { message: '"In Review" and "in review" are the same ClickUp status: write it one way in every stage' });
  assert.deepEqual(fake.sent, []);
});

test('resolveFields stamps a scope it finds lost and resolves; a live one clears the stamp (#1247)', async () => {
  const db = await seeded([task('a', 1)]);
  const fake = fakeClickupApi({ 'GET /v2/list/901': [{ ...LIST, archived: true }, LIST, { ...LIST, deleted: true }], 'GET /v2/user': [ME] });
  const warned: string[] = [];
  const source = adapter({ call: fake.call, db, warned });
  await source.resolveFields();
  assert.equal(lostReason(db, ROWS, KEY), 'archived');
  assert.deepEqual(warned, [`clickup:${TEAM}: ClickUp list 901 is archived`]);
  await source.resolveFields();
  assert.equal(lostReason(db, ROWS, KEY), undefined);
  assert.deepEqual(ids(await source.listItems()), ['CU-a']);
  await adapter({ call: fake.call, warned }).resolveFields();
  assert.equal(warned.length, 2, 'with no store a lost scope resolves too');
});

test('a scope out of reach rejects in the Hive\'s words, and a rate limit reaches the caller (#1247)', async () => {
  const source = adapter({ call: fakeClickupApi({ 'GET /v2/list/901': [new ClickupHttpError(401, 'OAUTH_027'), limited] }).call });
  await assert.rejects(source.resolveFields(), { message: 'ClickUp list 901 cannot be reached: it does not exist, or the connected user has no access to it' });
  await assert.rejects(source.resolveFields(), (err) => err === limited);
});

test('resolveFields refuses a cited column the scope lacks, and a createList outside it (#1247)', async () => {
  const cited = [...CITED, { column: 'Review', by: 'pr' }];
  await assert.rejects(adapter({ call: fakeClickupApi({ 'GET /v2/list/901': [LIST] }).call, cited }).resolveFields(),
    { message: '"Review" is not a status of ClickUp list 901: to do, in progress, done' });
  const folder = fakeClickupApi({
    'GET /v2/folder/801': [{ ...LIST, id: '801', name: 'Web' }],
    'GET /v2/space/701/folder': [{ folders: [{ id: '801', name: 'Web', lists: [{ id: '901', name: 'Sprint', override_statuses: false, statuses: STATUSES }] }] }],
  });
  await assert.rejects(adapter({ call: folder.call, source: { ...ON_FOLDER, createList: '902' } }).resolveFields(), { message: 'createList 902 is not a list of ClickUp folder 801' });
});

test('resolveFields renews the name of the same user only, and a failed write is only logged (#1247)', async () => {
  const answering = (user: unknown): ClickupCall => fakeClickupApi({ 'GET /v2/list/901': [LIST], 'GET /v2/user': [{ user }] }).call;
  const cases: [unknown, string[]][] = [
    [{ id: 7, username: 'Ana L.' }, ['7 Ana L.']], [{ id: 7, username: 'Ana Lima' }, []], [{ id: 9, username: 'Someone' }, []], [{ id: 7 }, []],
  ];
  for (const [user, expected] of cases) {
    const renewed: string[] = [];
    await adapter({ call: answering(user), renewName: async (userId, name) => { renewed.push(`${userId} ${name}`); } }).resolveFields();
    assert.deepEqual(renewed, expected, JSON.stringify(user));
  }
  const warned: string[] = [];
  await adapter({ call: answering({ id: 7, username: 'Ana L.' }), warned, renewName: async () => { throw new Error('EACCES'); } }).resolveFields();
  assert.deepEqual(warned, [`clickup:${TEAM}: user name not renewed (EACCES)`]);
});

test('item says where one live task stands, and stores nothing for a task with no row (#1247, #1256)', async () => {
  const { db } = await openReadModel(':memory:');
  const filter: FilterRule[] = [{ field: 'label', op: 'any', values: ['api'] }];
  const { call } = fakeClickupApi({ 'GET /v2/task/x': [
    task('x', 1), task('x', 1, inStatus('done')), task('x', 1, { tags: [] }), task('x', 1, { archived: true }),
    task('x', 1, { list: { id: '999', name: 'Other' } }), new ClickupHttpError(404, 'ITEM_013'), limited,
  ] });
  const source = adapter({ call, db, source: { filter } });
  const answers: unknown[] = [];
  for (let i = 0; i < 6; i++) {
    const read = await source.item('x', '');
    answers.push([read.reason, 'entry' in read ? read.entry.column : 'item' in read ? read.item.id : undefined]);
  }
  assert.deepEqual(answers, [['listing', 'To Do'], ['filter', 'done'], ['filter', 'To Do'], ['filter', 'To Do'], ['project', 'CU-x'], ['gone', undefined]]);
  await assert.rejects(source.item('x', ''), (err) => err === limited);
  assert.deepEqual(db.items.items(ROWS, ['x']), []);
});

test('a task of a subfolder is inside its Folder\'s scope for one more request, and one of the Folder itself for none (#1247)', async () => {
  const folders = { folders: [{ id: '802', name: 'Sub', parent_folder: '801', lists: [] }, { id: '801', name: 'Web', lists: [] }] };
  const fake = fakeClickupApi({ 'GET /v2/task/x': [task('x', 1), task('x', 1, { folder: { id: '802', name: 'Sub', hidden: false } })], 'GET /v2/space/701/folder': [folders] });
  const source = adapter({ call: fake.call, source: ON_FOLDER });
  assert.equal((await source.item('x', '')).reason, 'listing');
  assert.deepEqual(fake.sent, ['GET /v2/task/x']);
  assert.equal((await source.item('x', '')).reason, 'listing');
  assert.deepEqual(fake.sent, ['GET /v2/task/x', 'GET /v2/task/x', 'GET /v2/space/701/folder']);
});

test('setColumn sends the status by name and stores the task as it reads back (#1247)', async () => {
  const db = await seeded([task('a', 1)]);
  const fake = fakeClickupApi({ 'PUT /v2/task/a': [{}], 'GET /v2/task/a': [task('a', 5, inStatus('in progress'))] });
  const source = adapter({ call: fake.call, db });
  await source.setColumn('a', 'In Progress');
  assert.deepEqual([fake.sent, fake.bodies], [['PUT /v2/task/a', 'GET /v2/task/a'], [{ status: 'In Progress' }]]);
  assert.deepEqual((await source.listItems()).map((t) => [t.item.id, t.column]), [['CU-a', 'In Progress']]);
});

test('a move of a task with no stored row stores nothing (#1247)', async () => {
  const db = await seeded([task('a', 1)]);
  await adapter({ call: fakeClickupApi({ 'PUT /v2/task/z': [{}], 'GET /v2/task/z': [task('z', 5)] }).call, db }).setColumn('z', 'To Do');
  assert.deepEqual(db.items.items(ROWS, ['z']), []);
});

test('a status the task\'s List lacks rejects naming both, and nothing is read back; any other refusal propagates (#1247)', async () => {
  const db = await seeded([task('a', 1, { custom_id: 'WEB-7' })]);
  const refused = new ClickupHttpError(400, 'ITEM_114');
  const fake = fakeClickupApi({ 'PUT /v2/task/a': [refused, limited], 'PUT /v2/task/z': [refused] });
  const source = adapter({ call: fake.call, db });
  await assert.rejects(source.setColumn('a', 'Review'), { message: 'WEB-7: its ClickUp list has no status "Review"' });
  await assert.rejects(source.setColumn('z', 'Review'), { message: 'CU-z: its ClickUp list has no status "Review"' });
  await assert.rejects(source.setColumn('a', 'Review'), (err) => err === limited);
  assert.deepEqual(fake.sent, ['PUT /v2/task/a', 'PUT /v2/task/z', 'PUT /v2/task/a']);
});

const SUB = (id: string, parent: string): ClickupTask => task(id, 1, { parent });
const CLOSED_LIST = { ...LIST, statuses: [...STATUSES.slice(0, 2), { status: 'Shipped', type: 'closed', orderindex: 2 }] };

test('close moves the task to the closed status of its own List, whatever its name (#1250)', async () => {
  const db = await seeded([task('a', 1, { custom_id: 'WEB-7' })]);
  const fake = fakeClickupApi({ 'GET /v2/task/a': [task('a', 2), task('a', 5, inStatus('Shipped'))], 'GET /v2/list/901': [CLOSED_LIST], 'PUT /v2/task/a': [{}] });
  await adapter({ call: fake.call, db }).apply('a', { type: 'close', reason: 'wontDo', duplicateOf: 3 }, '');
  assert.deepEqual([fake.sent, fake.bodies], [['GET /v2/task/a', 'GET /v2/list/901', 'PUT /v2/task/a', 'GET /v2/task/a'], [{ status: 'Shipped' }]]);
});

test('close rejects naming the task when its List has no closed status, and a 404 propagates (#1250)', async () => {
  const db = await seeded([task('a', 1, { custom_id: 'WEB-7' })]);
  const open = { ...LIST, statuses: STATUSES.slice(0, 2) };
  const gone = new ClickupHttpError(404, 'ITEM_015');
  const fake = fakeClickupApi({ 'GET /v2/task/a': [task('a', 2), gone], 'GET /v2/task/z': [task('z', 2)], 'GET /v2/list/901': [open, open] });
  const source = adapter({ call: fake.call, db });
  await assert.rejects(source.apply('a', { type: 'close' }, ''), { message: 'WEB-7: its ClickUp list has no closed status' });
  await assert.rejects(source.apply('z', { type: 'close' }, ''), { message: 'CU-z: its ClickUp list has no closed status' });
  await assert.rejects(source.apply('a', { type: 'close' }, ''), (err) => err === gone);
});

test('delete sends DELETE and drops the task with its stored descendants at any depth, not a sibling (#1250)', async () => {
  const db = await seeded([task('a', 1), SUB('b', 'a'), SUB('c', 'b'), task('d', 1)]);
  const fake = fakeClickupApi({ 'GET /v2/task/a': [task('a', 2)], 'DELETE /v2/task/a': [{}] });
  await adapter({ call: fake.call, db }).apply('a', { type: 'delete' }, '');
  assert.deepEqual(fake.sent, ['GET /v2/task/a', 'DELETE /v2/task/a']);
  assert.deepEqual(db.items.items(ROWS, ['a', 'b', 'c', 'd']).map((s) => s.item.nodeId), ['d']);
  // a task that waits on one of them finds it done, not missing (#1255)
  const outside = storedOutside({ db, source: ROWS, scope: KEY });
  assert.deepEqual([...outside].map(([id, e]) => [id, e.key, e.isDone, e.isGone]).sort(), [['a', 'CU-a', true, true], ['b', 'CU-b', true, true], ['c', 'CU-c', true, true]]);
});

test('archive sends archived true and drops only the task\'s row, its children stay (#1250)', async () => {
  const db = await seeded([task('a', 1), SUB('b', 'a')]);
  const fake = fakeClickupApi({ 'GET /v2/task/a': [task('a', 2)], 'PUT /v2/task/a': [{}] });
  await adapter({ call: fake.call, db }).apply('a', { type: 'archive' }, '');
  assert.deepEqual([fake.sent, fake.bodies], [['GET /v2/task/a', 'PUT /v2/task/a'], [{ archived: true }]]);
  assert.deepEqual(db.items.items(ROWS, ['a', 'b']).map((s) => s.item.nodeId), ['b']);
  const outside = storedOutside({ db, source: ROWS, scope: KEY });
  assert.deepEqual([...outside].map(([id, e]) => [id, e.isDone, e.isGone]), [['a', true, false]]);
});

test('a task ClickUp no longer has is only dropped by a delete or an archive, with its stored children, and nothing is written (#1250)', async () => {
  const db = await seeded([task('a', 1), SUB('c', 'a'), task('b', 1)]);
  const gone = new ClickupHttpError(404, 'ITEM_015');
  const fake = fakeClickupApi({ 'GET /v2/task/a': [gone], 'GET /v2/task/b': [gone] });
  const source = adapter({ call: fake.call, db });
  await source.apply('a', { type: 'delete' }, '');
  await source.apply('b', { type: 'archive' }, '');
  assert.deepEqual(fake.sent, ['GET /v2/task/a', 'GET /v2/task/b']);
  assert.deepEqual(db.items.items(ROWS, ['a', 'b', 'c']), []);
  assert.deepEqual([...storedOutside({ db, source: ROWS, scope: KEY })].map(([id, e]) => [id, e.isGone]).sort(), [['a', true], ['b', true], ['c', true]]);
});

test('remove is no action of a clickup source (#1250)', async () => {
  await assert.rejects(adapter({}).apply('a', { type: 'remove' }, ''), { message: '"remove" is not an action of a clickup source' });
});

test('settingsOptions answers the scope\'s statuses in order, and a lost scope rejects as listItems does (#1247)', async () => {
  const source = adapter({ call: fakeClickupApi({ 'GET /v2/list/901': [LIST, { ...LIST, archived: true }] }).call });
  assert.deepEqual(await source.settingsOptions(), ['to do', 'in progress', 'done']);
  await assert.rejects(source.settingsOptions(), { message: 'ClickUp list 901 is archived' });
});

test('comments come oldest first as Markdown, linked to the task (#1247)', async () => {
  const comment = (id: string, minute: number, user: unknown) => ({ id, date: at(minute), user, comment: [{ text: `text ${id}`, attributes: { bold: true } }] });
  const { call } = fakeClickupApi({ 'GET /v2/task/a/comment': [{ comments: [comment('c2', 2, null), comment('c1', 1, { username: 'Ana Lima' })] }, { comments: [] }] });
  const comments = (await adapter({ call }).comments?.('a')) ?? [];
  assert.deepEqual(comments.map((c) => [c.author, c.createdAt, c.url]), [
    ['Ana Lima', iso(1), 'https://app.clickup.com/t/a'], ['Former user', iso(2), 'https://app.clickup.com/t/a'],
  ]);
  assert.match(comments[0].body, /\*\*text c1\*\*/);
});

test('a listed task is blocked while a stored blocker is open, and a blocked rule reads it, with no call (#1255)', async () => {
  const waiting = task('a', 1, { dependencies: [dependency('a', 'b')] });
  const blocked: FilterRule[] = [{ field: 'blocked', op: 'any' }];
  const fake = fakeClickupApi();
  const open = adapter({ call: fake.call, db: await seeded([waiting, task('b', 1)]), source: { filter: blocked } });
  assert.deepEqual((await open.listItems()).map((t) => [t.item.id, t.item.blockedBy]), [['CU-a', ['CU-b']]]);
  for (const type of ['done', 'closed']) {
    const db = await seeded([waiting, task('b', 1, { status: { status: 'done', type } })]);
    const [a] = await adapter({ call: fake.call, db }).listItems();
    assert.deepEqual([a.item.blockedBy, a.item.blockers?.blockedBy[0]?.state], [undefined, 'closed'], type);
  }
  assert.deepEqual(await open.findBlockers?.('a', 'task'), [{ id: 'CU-b', title: 'Task b', state: 'open' }]);
  assert.deepEqual(fake.sent, []);
});

test('one live read carries the task\'s blockers for no more than its own request (#1255)', async () => {
  const fake = fakeClickupApi({ 'GET /v2/task/a': [task('a', 1, { dependencies: [dependency('a', 'b'), dependency('a', 'z')] })] });
  const read = await adapter({ call: fake.call, db: await seeded([task('b', 1)]) }).item('a', '');
  assert.deepEqual('entry' in read && read.entry.item.blockedBy, ['CU-b', 'CU-z']);
  assert.deepEqual(fake.sent, ['GET /v2/task/a']);
});

test('relate answers the task as listed now, and no entry for one that is not listed (#1255)', async () => {
  const held = { dependencies: [dependency('a', 'b')] };
  const write = async (db: ReadModel, extra: ClickupTask) => {
    const { call } = fakeClickupApi({ 'GET /v2/task/a': [task('a', 1, extra), task('a', 1, { ...extra, ...held })], 'POST /v2/task/a/dependency': [{}], 'GET /v2/task/b': [task('b', 1), task('b', 1)] });
    return adapter({ call, db }).relate?.('a', { action: 'add', kind: 'blockedBy', ref: 'CU-b' });
  };
  const listed = await write(await seeded([task('a', 1), task('b', 1)]), {});
  assert.deepEqual([listed?.entry?.column, listed?.entry?.item.blockedBy], ['To Do', ['CU-b']]);
  assert.deepEqual(listed?.entry?.item.blockers, listed?.blockers);
  const uncited = await write(await seeded([task('a', 1, inStatus('done')), task('b', 1)]), inStatus('done'));
  assert.deepEqual([uncited?.entry, uncited?.blockers.blockedBy.length], [undefined, 1]);
  assert.equal((await write(await seeded([task('a', 1), task('b', 1)]), { archived: true }))?.entry, undefined);
  assert.equal((await write(await seeded([]), {}))?.entry, undefined, 'a task with no row is not in the listing');
});

test('a create stores the new task, so listItems lists it with its shown id before any round (#1259)', async () => {
  const db = await seeded([task('a', 1)]);
  const fake = fakeClickupApi({ 'POST /v2/list/901/task': [{ id: 'n', custom_id: 'WEB-9' }], 'GET /v2/task/n': [task('n', 5, { custom_id: 'WEB-9' })] });
  const source = adapter({ call: fake.call, db });
  assert.ok(source.create && source.createOptions && source.createDepth && source.comment, 'a clickup adapter creates');
  assert.deepEqual(await source.create({ title: 'New', body: 'Why', column: 'To Do', labels: ['api'] }), { itemId: 'n', ref: { id: 'WEB-9', url: 'https://app.clickup.com/t/n' } });
  assert.deepEqual(ids(await source.listItems()).sort(), ['CU-a', 'WEB-9']);
  const { db: empty } = await openReadModel(':memory:');
  const first = fakeClickupApi({ 'POST /v2/list/901/task': [{ id: 'm', custom_id: null }], 'GET /v2/task/m': [task('m', 5)] });
  const fresh = adapter({ call: first.call, db: empty });
  await fresh.create?.({ title: 'First', column: 'To Do', labels: [] });
  assert.deepEqual(ids(await fresh.listItems()), ['CU-m'], 'a read model with no listing yet lists it too');
});

test('a create under a parent reads it from its stored row, else live, and posts to its List; a gone parent is refused (#1259)', async () => {
  const db = await seeded([task('p', 1)]);
  const fake = fakeClickupApi({
    'POST /v2/list/901/task': [{ id: 'n1', custom_id: null }, { id: 'n2', custom_id: null }],
    'GET /v2/task/n1': [task('n1', 5, { parent: 'p' })], 'GET /v2/task/q': [task('q', 2)], 'GET /v2/task/n2': [task('n2', 6, { parent: 'q' })],
    'GET /v2/task/z': [new ClickupHttpError(404, 'ITEM_013')], 'GET /v2/task/never': [new ClickupHttpError(401, 'OAUTH_027')],
  });
  const source = adapter({ call: fake.call, db });
  await source.create?.({ title: 'Under p', column: 'To Do', labels: [], parent: 'p' });
  await source.create?.({ title: 'Under q', column: 'To Do', labels: [], parent: 'q' });
  await assert.rejects(source.create?.({ title: 'Under z', column: 'To Do', labels: [], parent: 'z' }) ?? Promise.resolve(),
    (err) => err instanceof CreateRefusedError && err.message === 'parent z is not a task ClickUp has');
  await assert.rejects(source.create?.({ title: 'Under never', column: 'To Do', labels: [], parent: 'never' }) ?? Promise.resolve(),
    (err) => err instanceof CreateRefusedError && err.message === 'parent never is not a task ClickUp has');
  assert.deepEqual(fake.sent, ['POST /v2/list/901/task', 'GET /v2/task/n1', 'GET /v2/task/q', 'POST /v2/list/901/task', 'GET /v2/task/n2', 'GET /v2/task/z', 'GET /v2/task/never']);
  assert.deepEqual(fake.bodies.map((b) => (b as { parent?: string }).parent), ['p', 'q']);
});

test('createDepth walks the stored rows with no call; createOptions reads createList and the Space\'s tags (#1259)', async () => {
  const db = await seeded([task('a', 1), task('b', 2, { parent: 'a' })]);
  const fake = fakeClickupApi({ 'GET /v2/list/901': [LIST], 'GET /v2/space/701/tag': [{ tags: [{ name: 'api' }] }] });
  const source = adapter({ call: fake.call, db });
  assert.deepEqual([await source.createDepth?.('a'), await source.createDepth?.('b')], [7, 6]);
  assert.deepEqual(fake.sent, []);
  assert.deepEqual(await source.createOptions?.(), { statuses: ['to do', 'in progress', 'done'], labels: ['api'] });
});

test('comment posts Markdown, and the comment reads back as the Markdown sent (#1259)', async () => {
  const read = { id: 'c1', date: at(2), user: { id: 7, username: 'Ana Lima' }, comment: [{ text: 'Plan ready\n' }] };
  const fake = fakeClickupApi({ 'POST /v2/task/a/comment': [{ id: 'c1' }], 'GET /v2/task/a/comment': [{ comments: [read] }, { comments: [read] }] });
  const source = adapter({ call: fake.call });
  await source.comment?.('a', 'Plan ready');
  assert.deepEqual(fake.bodies, [{ comment_markdown: 'Plan ready', notify_all: false }]);
  assert.deepEqual((await source.comments?.('a'))?.map((c) => c.body), ['Plan ready']);
});

const POINTS = { id: 'f-1', name: 'Points', type: 'number', type_config: {}, value: '3' };
const NO_MEMBERS = { teams: [{ id: TEAM, members: [] }] };

test('a field write stores the task, so the filter and the stored values read it: a custom field, Priority, the due date (#1253)', async () => {
  const before = task('a', 1, { custom_fields: [POINTS] });
  const db = await seeded([before]);
  const after = task('a', 2, { custom_fields: [{ ...POINTS, value: '5' }], priority: { id: '2', priority: 'high' }, due_date: String(Date.UTC(2026, 11, 25, 15)), due_date_time: false });
  const fake = fakeClickupApi({
    'GET /v2/task/a': [before, after], 'GET /v2/list/901': [LIST], 'GET /v2/team': [NO_MEMBERS], 'GET /v2/space/701/tag': [{ tags: [] }],
    'GET /v2/user': [ME], 'POST /v2/task/a/field/f-1': [{}],
  });
  const filter: FilterRule[] = [{ field: 'projectField', name: 'Points', op: 'any', values: ['5'] }];
  const source = adapter({ call: fake.call, db, source: { filter } });
  await source.fieldsOf?.('a', { fresh: true });
  const written = await source.setField?.('a', 'Points', 5);
  assert.equal(fake.sent.length, 7, 'the fresh read (4), the timezone (1), the write and the re-read');
  assert.equal(written?.entry?.item.id, 'CU-a', 'the filter passes on the new value');
  assert.equal(written?.row.out, undefined);
  assert.deepEqual(written?.row.fields, { List: 'Sprint', Folder: 'Web', Priority: 'high', 'Due date': '2026-12-25T15:00:00.000Z', Points: 5 });
  const stored = db.items.items(ROWS, ['a'])[0].values.filter((v) => ['Points', 'Priority', 'Due date'].includes(v.field)).map((v) => [v.field, v.value]);
  assert.deepEqual(stored, [['Due date', '2026-12-25T15:00:00.000Z'], ['Points', '5'], ['Priority', 'high']]);
});

test('the timezone resolveFields read is not read again, and a write off the filter answers no entry (#1253)', async () => {
  const t = task('a', 1, { custom_fields: [POINTS] });
  const db = await seeded([t]);
  const fake = fakeClickupApi({
    // resolveFields' read of the List, then the field read's statuses
    'GET /v2/list/901': [LIST, LIST], 'GET /v2/user': [{ user: { ...ME.user, timezone: 'Asia/Kolkata' } }],
    'GET /v2/task/a': [t, t], 'GET /v2/team': [NO_MEMBERS], 'GET /v2/space/701/tag': [{ tags: [] }], 'PUT /v2/task/a': [{}],
  });
  const filter: FilterRule[] = [{ field: 'projectField', name: 'Points', op: 'any', values: ['5'] }];
  const source = adapter({ call: fake.call, db, source: { filter } });
  await source.resolveFields();
  const written = await source.setField?.('a', 'Priority', 'low');
  assert.equal(fake.sent.filter((s) => s === 'GET /v2/user').length, 1);
  assert.equal(written?.entry, undefined);
  assert.equal(written?.row.out, 'filter');
});

test('a Status write moves as setColumn does, with its error for a status the List lacks (#1253)', async () => {
  const t = task('a', 1);
  const db = await seeded([t]);
  const fake = fakeClickupApi({
    'GET /v2/task/a': [t], 'GET /v2/list/901': [LIST], 'GET /v2/team': [NO_MEMBERS], 'GET /v2/space/701/tag': [{ tags: [] }], 'GET /v2/user': [ME],
    'PUT /v2/task/a': [new ClickupHttpError(400, 'ITEM_114')],
  });
  await assert.rejects(adapter({ call: fake.call, db }).setField?.('a', 'Status', 'done') ?? Promise.resolve(), { message: 'CU-a: its ClickUp list has no status "done"' });
});

test('with no credential fieldsOf and setField reject not connected before any call (#1253)', async () => {
  const fake = fakeClickupApi();
  const source = adapter({ call: fake.call, cred: null });
  for (const run of [source.fieldsOf?.('a'), source.setField?.('a', 'Priority', 'low')]) {
    await assert.rejects(run ?? Promise.resolve(), (err: unknown) => isNotConnected(err));
  }
  assert.deepEqual(fake.sent, []);
});

test('setRelation links two tasks and answers the task as listed now, each linked task named from the store; the source has no link types (#1257)', async () => {
  const db = await seeded([task('a', 1, { linked_tasks: [{ task_id: 'a', link_id: 'c' }] }), task('b', 1), task('c', 1)]);
  const both = [{ task_id: 'a', link_id: 'c' }, { task_id: 'a', link_id: 'b' }];
  const { call } = fakeClickupApi({
    'GET /v2/task/a': [task('a', 1, { linked_tasks: [both[0]] }), task('a', 1, { linked_tasks: both })], 'POST /v2/task/a/link/b': [{}], 'GET /v2/task/b': [task('b', 1)],
  });
  const source = adapter({ call, db });
  const written = await source.setRelation?.('a', { action: 'add', type: 'linked', direction: 'outward', ref: 'CU-b' });
  assert.deepEqual(written?.relations.map((r) => [r.id, r.title]), [['CU-b', 'Task b'], ['CU-c', 'Task c']]);
  assert.deepEqual(written?.entry?.item.relations, written?.relations);
  assert.equal(source.linkTypes, undefined);
});

test('item stores the live task over the row it has in this scope, and adds no row for a task with none (#1256)', async () => {
  const db = await seeded([task('a', 1)]);
  const fake = fakeClickupApi({ 'GET /v2/task/a': [task('a', 5, { dependencies: [dependency('a', 'b')] })], 'GET /v2/task/z': [task('z', 5)] });
  const source = adapter({ call: fake.call, db });
  await source.item('a', '');
  await source.item('z', '');
  assert.deepEqual((await source.listItems()).find((t) => t.item.id === 'CU-a')?.item.blockedBy, ['CU-b']);
  assert.deepEqual(db.items.items(ROWS, ['z']), []);
});
