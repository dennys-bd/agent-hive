import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadBlockerRefError, BadRelationTypeError, BlockerRefNotFoundError, RelationRereadError, SelfBlockerError } from '../../src/blocker-errors.js';
import { ItemNotOnSourceError } from '../../src/field-values.js';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import { LINKED, relationsOf, setRelation } from '../../src/sources/clickup-links.js';
import { type OutsideTask, putOutside } from '../../src/sources/clickup-outside.js';
import type { ClickupTask } from '../../src/sources/clickup-queries.js';
import { NO_OTHERS, othersOf, type RelationsContext, type RowsStore } from '../../src/sources/clickup-relations.js';
import { writeItem } from '../../src/sources/item-sync.js';
import type { RelationChange, SourceItem } from '../../src/types.js';
import { fakeClickupApi, iso, task, TEAM } from './clickup-fakes.js';

const SOURCE = `clickup:${TEAM}:7`;
const KEY = 'list:901';
const DONE: ClickupTask = { status: { status: 'done', type: 'done' } };
const LINK = { type: 'linked', direction: 'outward', phrase: 'linked to' } as const;

/** A store with these tasks in List 901. */
async function storeWith(...tasks: ClickupTask[]): Promise<RowsStore & { db: ReadModel }> {
  const { db } = await openReadModel(':memory:');
  for (const t of tasks) writeItem(db, clickupItemOf(SOURCE, KEY, t));
  return { db, source: SOURCE, scope: KEY };
}
const entryOf = (extra: Partial<OutsideTask> = {}): OutsideTask => ({ key: 'CU-x', title: 'Read', isDone: false, isGone: false, updatedAt: iso(5), readAt: iso(5), ...extra });

test('relationsOf names each linked task by its row, its outside entry or its shown id, under one phrase, outward (#1257)', async () => {
  const store = await storeWith(task('b', 1, { custom_id: 'WEB-7', ...DONE }));
  putOutside(store, 'x', entryOf({ key: 'OPS-3' }));
  assert.deepEqual(relationsOf(['b', 'x', 'z'], othersOf(store, ['b', 'x', 'z'])), [
    { id: 'WEB-7', title: 'Task b', state: 'closed', ...LINK }, { id: 'OPS-3', title: 'Read', state: 'open', ...LINK }, { id: 'CU-z', title: '', state: 'open', ...LINK },
  ]);
  assert.deepEqual(relationsOf(undefined, NO_OTHERS), []);
  assert.deepEqual(relationsOf(['b', 7, null], NO_OTHERS).map((r) => r.id), ['CU-b'], 'only ids are read');
});

const deleted = new ClickupHttpError(404, 'ITEM_013');
const limited = new SourceRateLimitError('2026-12-02T11:00:00.000Z');
const add = (ref: string, type = LINKED): RelationChange => ({ action: 'add', type, direction: 'outward', ref });
const remove = (ref: string): RelationChange => ({ action: 'remove', type: LINKED, direction: 'outward', ref });
const linkedTo = (id: string, ...others: string[]): ClickupTask => task(id, 1, { linked_tasks: others.map((other) => ({ task_id: id, link_id: other })) });
const linkedIn = (store: RowsStore, id: string): unknown => store.db.items.items(SOURCE, [id])[0]?.item.data.linkedIds;
const linkTo = (id: string): object => ({ id, title: `Task ${id.slice(3)}`, state: 'open', ...LINK });

/** setRelation on task `a` over these answers: what it answered and the requests in order, the query left out. */
async function run(answers: Record<string, unknown[]>, change: RelationChange, store?: RowsStore, entryOf: RelationsContext['entryOf'] = () => undefined) {
  const fake = fakeClickupApi(answers);
  const requests: string[] = [];
  const call = (path: string, init: RequestInit = {}): Promise<unknown> => {
    requests.push(`${init.method ?? 'GET'} ${path.split('?')[0]}`);
    return fake.call(path, init);
  };
  const outcome = await setRelation({ call, team: TEAM, entryOf, ...(store === undefined ? {} : { store }) }, 'a', change)
    .then((written) => ({ written, err: undefined }), (err: unknown) => ({ written: undefined, err }));
  return { ...outcome, requests };
}

test('an add links the task to a stored one with no lookup, re-reads both, and both rows learn of it (#1257)', async () => {
  const store = await storeWith(task('a', 1), task('b', 1, { custom_id: 'WEB-7' }));
  const { written, requests } = await run({
    'GET /v2/task/a': [task('a', 1), linkedTo('a', 'b')], 'POST /v2/task/a/link/b': [{}],
    'GET /v2/task/b': [task('b', 1, { custom_id: 'WEB-7', linked_tasks: [{ task_id: 'a', link_id: 'b' }] })],
  }, add('WEB-7'), store);
  assert.deepEqual(written, { relations: [{ id: 'WEB-7', title: 'Task b', state: 'open', ...LINK }] });
  assert.deepEqual(requests, ['GET /v2/task/a', 'POST /v2/task/a/link/b', 'GET /v2/task/a', 'GET /v2/task/b']);
  assert.deepEqual([linkedIn(store, 'a'), linkedIn(store, 'b')], [['b'], ['a']]);
});

test('a removal finds the linked task by CU-<id>, by custom id and by URL among its own links, even one deleted (#1257)', async () => {
  for (const ref of ['CU-x', 'OPS-3', 'https://app.clickup.com/t/x']) {
    const store = await storeWith(linkedTo('a', 'x'));
    putOutside(store, 'x', entryOf({ key: 'OPS-3' }));
    const { written, requests } = await run({
      'GET /v2/task/a': [linkedTo('a', 'x'), task('a', 1)], 'DELETE /v2/task/a/link/x': [undefined], 'GET /v2/task/x': [deleted],
    }, remove(ref), store);
    assert.deepEqual([written, requests], [{ relations: [] }, ['GET /v2/task/a', 'DELETE /v2/task/a/link/x', 'GET /v2/task/a', 'GET /v2/task/x']], ref);
    assert.deepEqual(linkedIn(store, 'a'), [], ref);
  }
});

test('a link already there on add, or absent on remove, sends nothing and answers the relations (#1257)', async () => {
  const store = await storeWith(linkedTo('a', 'b'), task('b', 1), task('c', 1));
  for (const change of [add('CU-b'), remove('CU-c')]) {
    const { written, requests } = await run({ 'GET /v2/task/a': [linkedTo('a', 'b')] }, change, store);
    assert.deepEqual([written, requests], [{ relations: [linkTo('CU-b')] }, ['GET /v2/task/a']], JSON.stringify(change));
  }
});

test('another type, a malformed ref, one nothing answers, the task\'s own and a gone task are refused, and nothing is written (#1257)', async () => {
  const store = await storeWith(task('a', 1));
  const typed = await run({}, add('CU-b', 'Relates'), store);
  assert.ok(typed.err instanceof BadRelationTypeError);
  assert.deepEqual(typed.requests, [], 'refused before any call');
  const malformed = await run({}, add('not a ref'), store);
  assert.ok(malformed.err instanceof BadBlockerRefError);
  const unknown = await run({ 'GET /v2/task/a': [task('a', 1)], 'GET /v2/task/zz': [deleted] }, add('CU-zz'), store);
  assert.ok(unknown.err instanceof BlockerRefNotFoundError);
  const own = await run({ 'GET /v2/task/a': [task('a', 1)] }, add('CU-a'), store);
  assert.ok(own.err instanceof SelfBlockerError);
  const gone = await run({ 'GET /v2/task/a': [deleted] }, add('CU-b'), store);
  assert.ok(gone.err instanceof ItemNotOnSourceError);
  for (const { requests } of [malformed, unknown, own, gone]) assert.ok(requests.every((r) => r.startsWith('GET ')), 'no write');
});

test('a re-read that fails after the write says so, with the relations when they were read (#1257)', async () => {
  const store = await storeWith(task('a', 1), task('b', 1));
  const own = await run({ 'GET /v2/task/a': [task('a', 1), limited], 'POST /v2/task/a/link/b': [{}] }, add('CU-b'), store);
  assert.ok(own.err instanceof RelationRereadError);
  assert.equal(own.err.relations, undefined);
  const other = await run({ 'GET /v2/task/a': [task('a', 1), linkedTo('a', 'b')], 'POST /v2/task/a/link/b': [{}], 'GET /v2/task/b': [limited] }, add('CU-b'), store);
  assert.ok(other.err instanceof RelationRereadError);
  assert.deepEqual(other.err.relations, [linkTo('CU-b')]);
});

test('a task with its own row answers its entry, built with the re-read other task (#1257)', async () => {
  const store = await storeWith(task('a', 1), task('b', 1));
  const entry: SourceItem = { item: { itemId: 'a', id: 'CU-a', title: 'Task a', body: '', url: '' }, column: 'To Do' };
  const seen: (string | undefined)[] = [];
  const { written } = await run({
    'GET /v2/task/a': [task('a', 1), linkedTo('a', 'b')], 'POST /v2/task/a/link/b': [{}], 'GET /v2/task/b': [task('b', 1, { name: 'Renamed' })],
  }, add('CU-b'), store, (_read, otherOf) => { seen.push(otherOf('b')?.title); return entry; });
  assert.deepEqual([written?.entry, seen], [entry, ['Renamed']]);
  assert.deepEqual(written?.relations.map((r) => r.title), ['Renamed']);
});
