import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WireError } from '../../src/read-model/normalize.js';
import { addTag, type ClickupScope, clearCustomField, deleteDependency, isoOfMs, listTasks, memberName, postComment, postDependency, postTask, putStatus, putTask, readComments, readTask, readTaskByCustomId, readUser, removeTag, scopeKey, setCustomField } from '../../src/sources/clickup-queries.js';
import { at, fakeClickup, fakeClickupApi, iso, page, queryOf, task, TASKS, TEAM } from './clickup-fakes.js';

const LIST: ClickupScope = { kind: 'list', id: '901' };

test('a scope filters by its own kind and is named by it', async () => {
  for (const [kind, filter] of [['space', 'space_ids[]'], ['folder', 'project_ids[]'], ['list', 'list_ids[]']] as const) {
    const { call, paths } = fakeClickup({ [TASKS]: [page([])] });
    assert.deepEqual(await listTasks(call, TEAM, { kind, id: '55' }, { orderBy: 'created' }), []);
    assert.deepEqual(Object.fromEntries(queryOf(paths[0])), {
      [filter]: '55', subtasks: 'true', include_closed: 'true', include_markdown_description: 'true', order_by: 'created', page: '0',
    });
    assert.equal(scopeKey({ kind, id: '55' }), `${kind}:55`);
  }
});

test('the cursor and archived are sent only when asked, on every page', async () => {
  const { call, paths } = fakeClickup({ [TASKS]: [page([task('a', 2)], false), page([task('b', 1)])] });
  const pages = await listTasks(call, TEAM, LIST, { orderBy: 'updated', updatedSince: Number(at(1)), archived: true });
  assert.deepEqual(pages.map((p) => p.map((t) => t.id)), [['a'], ['b']]);
  assert.deepEqual(paths.map((p) => ['page', 'order_by', 'date_updated_gt', 'archived'].map((k) => queryOf(p).get(k))),
    [['0', 'updated', at(1), 'true'], ['1', 'updated', at(1), 'true']]);
});

test('an empty page ends the listing, and one that never ends is stopped', async () => {
  const { call, paths } = fakeClickup({ [TASKS]: [page([task('a', 1)], false), page([], false)] });
  const pages = await listTasks(call, TEAM, LIST, { orderBy: 'created' });
  assert.deepEqual(pages.map((p) => p.length), [1, 0], 'the empty page is kept: the listing took two requests');
  assert.equal(paths.length, 2);
  await assert.rejects(listTasks(async () => page([task('a', 1)], false), TEAM, LIST, { orderBy: 'created' }), WireError);
});

test('an id that is not one is refused before any call', async () => {
  const { call, paths } = fakeClickup({});
  for (const bad of ['', 'a/b', '1&archived=true', '../user']) {
    await assert.rejects(listTasks(call, bad, LIST, { orderBy: 'created' }), /clickup id is not one/);
    await assert.rejects(listTasks(call, TEAM, { kind: 'list', id: bad }, { orderBy: 'created' }), /clickup id is not one/);
    await assert.rejects(readTask(call, bad), /clickup id is not one/);
    await assert.rejects(readTaskByCustomId(call, TEAM, bad), /clickup id is not one/);
    await assert.rejects(readComments(call, bad), /clickup id is not one/);
  }
  assert.deepEqual(paths, []);
});

test('one task is read by its id, and by its custom id with the team', async () => {
  const { call, paths } = fakeClickup({ '/v2/task/abc1': [task('abc1', 1)], '/v2/task/WEB-7': [task('abc1', 1)] });
  assert.equal((await readTask(call, 'abc1')).id, 'abc1');
  assert.equal((await readTaskByCustomId(call, TEAM, 'WEB-7')).id, 'abc1');
  assert.deepEqual(paths.map((p) => Object.fromEntries(queryOf(p))), [
    { include_markdown_description: 'true' }, { include_markdown_description: 'true', custom_task_ids: 'true', team_id: TEAM },
  ]);
});

const comment = (id: string, minute: number, text: string) => ({ id, date: at(minute), user: { username: 'Ana Lima' }, comment: [{ text, attributes: { bold: true } }] });

test('comments page from the last one read and come out oldest first, as Markdown', async () => {
  const path = '/v2/task/abc1/comment';
  const { call, paths } = fakeClickup({ [path]: [
    { comments: [comment('c3', 3, 'three'), comment('c2', 2, 'two')] }, { comments: [comment('c1', 1, 'one')] }, { comments: [comment('c1', 1, 'one')] },
  ] });
  const read = await readComments(call, 'abc1');
  assert.deepEqual(read.map((c) => [c.id, c.author, c.created]), [['c1', 'Ana Lima', iso(1)], ['c2', 'Ana Lima', iso(2)], ['c3', 'Ana Lima', iso(3)]]);
  assert.match(read[0].body, /\*\*one\*\*/);
  assert.deepEqual(paths.map((p) => Object.fromEntries(queryOf(p))), [{}, { start: at(2), start_id: 'c2' }, { start: at(1), start_id: 'c1' }]);
});

test('an answer of the wrong shape names the call and never quotes the answer', async () => {
  const secret = 'the body of a task';
  for (const answer of [undefined, secret, { tasks: secret }, { tasks: [secret] }]) {
    await assert.rejects(listTasks(async () => answer, TEAM, LIST, { orderBy: 'created' }), (err: Error) => err instanceof WireError && !err.message.includes(secret));
  }
  await assert.rejects(readComments(async () => ({ comments: [{ id: 'c1', date: secret }] }), 'abc1'), (err: Error) => err instanceof WireError && !err.message.includes(secret));
});

test('a date is a string or a number of milliseconds, and a member is named by username, else email', () => {
  assert.deepEqual([isoOfMs(at(1)), isoOfMs(Number(at(1))), isoOfMs('soon'), isoOfMs(null), isoOfMs('')], [iso(1), iso(1), undefined, undefined, undefined]);
  assert.deepEqual([memberName({ username: 'Ana Lima', email: 'ana@example.com' }), memberName({ username: null, email: 'ana@example.com' }), memberName({}), memberName(null)],
    ['Ana Lima', 'ana@example.com', undefined, undefined]);
});

test('a status is written by name on the task alone, and an id that is not one is refused before the call (#1247)', async () => {
  const sent: unknown[] = [];
  const call = async (path: string, init?: RequestInit): Promise<unknown> => { sent.push([init?.method, path, init?.body]); return {}; };
  await putStatus(call, 'abc1', 'In Review');
  assert.deepEqual(sent, [['PUT', '/v2/task/abc1', '{"status":"In Review"}']]);
  await assert.rejects(putStatus(call, 'a/b', 'done'), /clickup id is not one/);
  assert.equal(sent.length, 1);
});

test('the connected user is an id and the name a task\'s assignees are stored under (#1247)', async () => {
  const { call } = fakeClickup({ '/v2/user': [
    { user: { id: 7, username: 'Ana Lima', email: 'ana@example.com' } }, { user: { id: '7', username: null, email: 'ana@example.com' } }, { user: { id: 7 } }, { user: null },
  ] });
  assert.deepEqual(await readUser(call), { id: '7', name: 'Ana Lima' });
  assert.deepEqual(await readUser(call), { id: '7', name: 'ana@example.com' });
  assert.deepEqual(await readUser(call), { id: '7' });
  await assert.rejects(readUser(call), WireError);
});

test('a dependency is written on one task naming the other, and an id that is not one is refused before the call (#1255)', async () => {
  const sent: unknown[] = [];
  const call = async (path: string, init?: RequestInit): Promise<unknown> => { sent.push([init?.method, path, init?.body]); return {}; };
  await postDependency(call, 'a', { depends_on: 'b' });
  await postDependency(call, 'a', { dependency_of: 'c' });
  await deleteDependency(call, 'a', 'b');
  assert.deepEqual(sent, [
    ['POST', '/v2/task/a/dependency', '{"depends_on":"b"}'], ['POST', '/v2/task/a/dependency', '{"dependency_of":"c"}'],
    ['DELETE', '/v2/task/a/dependency?depends_on=b', undefined],
  ]);
  for (const run of [() => postDependency(call, 'a/b', { depends_on: 'c' }), () => postDependency(call, 'a', { depends_on: 'b c' }), () => deleteDependency(call, 'a', 'b&c')]) {
    await assert.rejects(run, /clickup id is not one/);
  }
  assert.equal(sent.length, 3);
});

test('maxPages ends the listing with what was read (#1248)', async () => {
  const { call, paths } = fakeClickup({ [TASKS]: [page([task('a', 2)], false), page([task('b', 1)], false), page([task('c', 0)])] });
  const pages = await listTasks(call, TEAM, LIST, { orderBy: 'updated', maxPages: 2 });
  assert.deepEqual(pages.map((p) => p.map((t) => t.id)), [['a'], ['b']]);
  assert.equal(paths.length, 2);
  const short = fakeClickup({ [TASKS]: [page([task('a', 1)])] });
  assert.equal((await listTasks(short.call, TEAM, LIST, { orderBy: 'updated', maxPages: 2 })).length, 1, 'the last page still ends it first');
});

test('postTask posts the body to the List and answers the new ids; postComment sends Markdown (#1259)', async () => {
  const fake = fakeClickupApi({
    'POST /v2/list/901/task': [{ id: '86a', custom_id: 'WEB-9', name: 'Fix' }, { id: '86b', custom_id: null }],
    'POST /v2/task/86a/comment': [{ id: 'c1' }],
  });
  const body = { name: 'Fix', markdown_content: 'Why', tags: ['api'], status: 'to do', parent: '86p' };
  assert.deepEqual(await postTask(fake.call, '901', body), { id: '86a', customId: 'WEB-9' });
  assert.deepEqual(await postTask(fake.call, '901', { name: 'x', tags: [], status: 'to do' }), { id: '86b', customId: null });
  await postComment(fake.call, '86a', 'Plan **ready**');
  assert.deepEqual(fake.sent, ['POST /v2/list/901/task', 'POST /v2/list/901/task', 'POST /v2/task/86a/comment']);
  assert.deepEqual(fake.bodies, [body, { name: 'x', tags: [], status: 'to do' }, { comment_markdown: 'Plan **ready**', notify_all: false }]);
  await assert.rejects(postTask(fake.call, '9/01', body), { message: 'clickup id is not one' });
});

test('the writes send their method, path and body; a tag name is encoded (#1253)', async () => {
  const fake = fakeClickupApi({
    'PUT /v2/task/a': [{}], 'POST /v2/task/a/field/f-1': [{}], 'DELETE /v2/task/a/field/f-1': [{}],
    'POST /v2/task/a/tag/hp%20case%20%C3%A9': [{}], 'DELETE /v2/task/a/tag/api': [{}],
  });
  await putTask(fake.call, 'a', { priority: null });
  await setCustomField(fake.call, 'a', 'f-1', { value: 5, value_options: { time: false } });
  await clearCustomField(fake.call, 'a', 'f-1');
  await addTag(fake.call, 'a', 'hp case é');
  await removeTag(fake.call, 'a', 'api');
  assert.deepEqual(fake.sent, ['PUT /v2/task/a', 'POST /v2/task/a/field/f-1', 'DELETE /v2/task/a/field/f-1', 'POST /v2/task/a/tag/hp%20case%20%C3%A9', 'DELETE /v2/task/a/tag/api']);
  assert.deepEqual(fake.bodies, [{ priority: null }, { value: 5, value_options: { time: false } }]);
  await assert.rejects(clearCustomField(fake.call, 'a', 'f/1'), { message: 'clickup id is not one' });
});

test('readUser answers the timezone when ClickUp gives one (#1253)', async () => {
  const fake = fakeClickupApi({ 'GET /v2/user': [{ user: { id: 7, username: 'Ana Lima', timezone: 'America/Sao_Paulo' } }] });
  assert.deepEqual(await readUser(fake.call), { id: '7', name: 'Ana Lima', timezone: 'America/Sao_Paulo' });
});

test('addTag and removeTag refuse "." and ".." and a name with "/" before any call (#1253)', async () => {
  const fake = fakeClickupApi({});
  for (const tag of ['.', '..', 'a/b']) {
    await assert.rejects(removeTag(fake.call, 'a', tag), { message: `the tag "${tag}" cannot be changed through ClickUp's API` });
    await assert.rejects(addTag(fake.call, 'a', tag), { message: `the tag "${tag}" cannot be changed through ClickUp's API` });
  }
  assert.deepEqual(fake.sent, []);
});
