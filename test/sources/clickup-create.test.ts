import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CreateRefusedError, IssuePlacementError } from '../../src/source-create.js';
import {
  CLICKUP_MAX_DEPTH, type ClickupCreateDeps, type ClickupParent, clickupCreateDepth, createClickupTask, parentOfRow, readClickupCreateOptions,
} from '../../src/sources/clickup-create.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import type { ClickupCall, ClickupScope, ClickupTask } from '../../src/sources/clickup-queries.js';
import { fakeClickupApi, task } from './clickup-fakes.js';

// Made-up ids, as every ClickUp test: no test calls ClickUp
const ON_LIST: ClickupScope = { kind: 'list', id: '901' };
const ON_SPACE: ClickupScope = { kind: 'space', id: '701' };
const FIELDS = { title: 'Fix login', body: 'Steps **here**', column: 'to do', labels: ['api', 'new-tag'] };
const MADE = { id: '86a', custom_id: null };
const parentAt = (id: string, parentId: string | null, listId: string | null = '901'): ClickupParent =>
  ({ id, key: `CU-${id}`, parentId, listId, folderId: '801', spaceId: '701' });

/** p0, the root, down to p<depth>: each p<n> under p<n-1>, so p<n> is n levels below the root. */
function chain(depth: number): Map<string, ClickupParent> {
  return new Map(Array.from({ length: depth + 1 }, (_, n): [string, ClickupParent] => [`p${n}`, parentAt(`p${n}`, n === 0 ? null : `p${n - 1}`)]));
}

function built(call: ClickupCall, parents = new Map<string, ClickupParent>(), scope = ON_LIST) {
  const placed: ClickupTask[] = [];
  const asked: string[] = [];
  const deps: ClickupCreateDeps = {
    call, createList: '901', scope,
    parentOf: async (id) => {
      asked.push(id);
      const found = parents.get(id);
      if (found === undefined) throw new Error(`no row for ${id}`);
      return found;
    },
    place: (read) => { placed.push(read); },
  };
  return { deps, placed, asked };
}
const refusal = (message: string) => (err: unknown) => err instanceof CreateRefusedError && err.message === message;

test('a create with no parent posts to createList with the Markdown body, the tags as sent and the status, then places the task it reads back (#1259)', async () => {
  const fake = fakeClickupApi({ 'POST /v2/list/901/task': [MADE], 'GET /v2/task/86a': [task('86a', 5)] });
  const run = built(fake.call);
  assert.deepEqual(await createClickupTask(run.deps, FIELDS), { itemId: '86a', ref: { id: 'CU-86a', url: 'https://app.clickup.com/t/86a' } });
  assert.deepEqual(fake.sent, ['POST /v2/list/901/task', 'GET /v2/task/86a']);
  assert.deepEqual(fake.bodies, [{ name: 'Fix login', markdown_content: 'Steps **here**', tags: ['api', 'new-tag'], status: 'to do' }]);
  assert.deepEqual(run.placed.map((t) => t.id), ['86a']);
});

test('a custom id names the ref, and an empty body sends no markdown_content (#1259)', async () => {
  const fake = fakeClickupApi({ 'POST /v2/list/901/task': [{ id: '86b', custom_id: 'WEB-9' }], 'GET /v2/task/86b': [task('86b', 5, { custom_id: 'WEB-9' })] });
  const made = await createClickupTask(built(fake.call).deps, { title: 'x', column: 'to do', labels: [] });
  assert.deepEqual(made.ref, { id: 'WEB-9', url: 'https://app.clickup.com/t/86b' });
  assert.deepEqual(fake.bodies, [{ name: 'x', tags: [], status: 'to do' }]);
});

test('with a parent the task is posted to the parent\'s List, under it (#1259)', async () => {
  const fake = fakeClickupApi({ 'POST /v2/list/902/task': [MADE], 'GET /v2/task/86a': [task('86a', 5, { parent: '86p' })] });
  const run = built(fake.call, new Map([['86p', parentAt('86p', null, '902')]]), ON_SPACE);
  await createClickupTask(run.deps, { ...FIELDS, parent: '86p' });
  assert.deepEqual(fake.sent, ['POST /v2/list/902/task', 'GET /v2/task/86a']);
  assert.deepEqual(fake.bodies, [{ name: 'Fix login', markdown_content: 'Steps **here**', tags: ['api', 'new-tag'], status: 'to do', parent: '86p' }]);
});

test('CRTSK_001 is refused naming the status, ITEM_224 naming the parent, another 400 in neutral words; anything else propagates (#1259)', async () => {
  const failing = new ClickupHttpError(500);
  const fake = fakeClickupApi({ 'POST /v2/list/901/task': [new ClickupHttpError(400, 'CRTSK_001'), new ClickupHttpError(400, 'ITEM_224'), new ClickupHttpError(400, 'INPUT_005'), failing] });
  const run = built(fake.call, chain(0));
  await assert.rejects(createClickupTask(run.deps, FIELDS), refusal('the ClickUp list has no status "to do"'));
  await assert.rejects(createClickupTask(run.deps, { ...FIELDS, parent: 'p0' }), refusal('CU-p0 is 7 levels deep: ClickUp nests nothing under it'));
  await assert.rejects(createClickupTask(run.deps, FIELDS), refusal('ClickUp refused the task'));
  await assert.rejects(createClickupTask(run.deps, FIELDS), (err) => err === failing);
  assert.deepEqual(run.placed, []);
});

test('a parent 7 levels deep, outside the scope or with no List is refused before any call (#1259)', async () => {
  const fake = fakeClickupApi();
  const deep = built(fake.call, chain(CLICKUP_MAX_DEPTH));
  await assert.rejects(createClickupTask(deep.deps, { ...FIELDS, parent: 'p7' }), refusal('CU-p7 is 7 levels deep: ClickUp nests nothing under it'));
  assert.equal(deep.asked.length, CLICKUP_MAX_DEPTH + 1);
  const outside = built(fake.call, new Map([['86p', parentAt('86p', null, '999')], ['86q', parentAt('86q', null, null)]]));
  await assert.rejects(createClickupTask(outside.deps, { ...FIELDS, parent: '86p' }), refusal('CU-86p is in a List outside ClickUp list 901'));
  await assert.rejects(createClickupTask(outside.deps, { ...FIELDS, parent: '86q' }), refusal('CU-86q is in a List outside ClickUp list 901'));
  assert.deepEqual(fake.sent, []);
});

test('no status and an issue type are refused before any call (#1259)', async () => {
  const fake = fakeClickupApi();
  const run = built(fake.call);
  await assert.rejects(createClickupTask(run.deps, { ...FIELDS, column: null }), refusal('a ClickUp task always has a status'));
  await assert.rejects(createClickupTask(run.deps, { ...FIELDS, issueType: 'Bug' }), refusal('a ClickUp source has no issue types'));
  assert.deepEqual(fake.sent, []);
});

test('a failed read back once the task exists rejects with its ref, so no retry makes a second one (#1259)', async () => {
  const fake = fakeClickupApi({ 'POST /v2/list/901/task': [MADE], 'GET /v2/task/86a': [new ClickupHttpError(500)] });
  await assert.rejects(createClickupTask(built(fake.call).deps, FIELDS), (err) => err instanceof IssuePlacementError && err.ref.id === 'CU-86a');
});

test('createDepth is 7 minus the task\'s depth below its root, and a chain longer than 8 steps is refused (#1259)', async () => {
  const run = built(fakeClickupApi().call, chain(CLICKUP_MAX_DEPTH));
  assert.deepEqual([await clickupCreateDepth(run.deps.parentOf, 'p0'), await clickupCreateDepth(run.deps.parentOf, 'p1'), await clickupCreateDepth(run.deps.parentOf, 'p7')], [7, 6, 0]);
  const loop = built(fakeClickupApi().call, new Map([['a', parentAt('a', 'b')], ['b', parentAt('b', 'a')]]));
  await assert.rejects(clickupCreateDepth(loop.deps.parentOf, 'a'), refusal('CU-a has more than 7 levels above it: ClickUp nests nothing under it'));
});

test('the dialog\'s options are createList\'s statuses in order and the Space\'s tags, with no issue types (#1259)', async () => {
  const statuses = [{ status: 'to do', type: 'open', orderindex: 0 }, { status: 'in progress', type: 'custom', orderindex: 1 }];
  const fake = fakeClickupApi({ 'GET /v2/list/901': [{ id: '901', name: 'Sprint', statuses }], 'GET /v2/space/701/tag': [{ tags: [{ name: 'api' }, { name: 'urgent' }] }] });
  assert.deepEqual(await readClickupCreateOptions(fake.call, '901', '701'), { statuses: ['to do', 'in progress'], labels: ['api', 'urgent'] });
});

test('a stored row gives the parent its key, its parent and where it lives (#1259)', () => {
  const row = clickupItemOf('clickup:9001:7', 'list:901', task('86p', 1, { custom_id: 'WEB-1', parent: '86q' })).item;
  assert.deepEqual(parentOfRow(row), { id: '86p', key: 'WEB-1', parentId: '86q', listId: '901', folderId: '801', spaceId: '701' });
});
