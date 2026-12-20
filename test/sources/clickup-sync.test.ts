import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { WireError } from '../../src/read-model/normalize.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { clickupItemOf } from '../../src/sources/clickup-item.js';
import type { ClickupScope, ClickupTask } from '../../src/sources/clickup-queries.js';
import { lostReason, passScope, syncScope } from '../../src/sources/clickup-sync.js';
import { writeItem } from '../../src/sources/item-sync.js';
import { at, fakeClickup, iso, page, queryOf, task, TASKS, TEAM } from './clickup-fakes.js';

const SOURCE = `clickup:${TEAM}:7`;
const SCOPE: ClickupScope = { kind: 'list', id: '901' };
const KEY = 'list:901';
const LIST_PATH = '/v2/list/901';
const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const LIST = { id: '901', name: 'Sprint', deleted: false, archived: false, space: { id: '701' }, statuses: [{ status: 'to do', type: 'open', orderindex: 0 }, { status: 'done', type: 'closed', orderindex: 1 }] };
const limited = new SourceRateLimitError('2026-12-02T11:00:00.000Z');

const memory = async (): Promise<ReadModel> => (await openReadModel(':memory:', { now: () => NOW })).db;
const depsOf = (db: ReadModel, answers: Record<string, unknown[]>, scope = SCOPE) => {
  const { call, paths } = fakeClickup(answers);
  return { deps: { call, db, source: SOURCE, team: TEAM, scope, now: () => NOW }, paths };
};
const run = (db: ReadModel, listings: unknown[], list: unknown = LIST) => passScope(depsOf(db, { [LIST_PATH]: [list], [TASKS]: listings }).deps);
const round = (db: ReadModel, normal: unknown, archived: unknown = page([])) => depsOf(db, { [TASKS]: [normal, archived] });
// Everything a failed read must leave as it was
const snapshot = (db: ReadModel) => ({
  rows: db.items.items(SOURCE, ['a', 'b', 'c', 'd']), listing: db.items.listing(SOURCE, KEY), fields: db.items.fields(SOURCE, KEY),
  cursor: db.items.cursor(SOURCE, KEY), lost: db.scope(SOURCE, KEY, 'lost'),
});
const seeded = async (tasks: ClickupTask[]): Promise<ReadModel> => {
  const db = await memory();
  await run(db, [page(tasks)]);
  return db;
};
const listing = (db: ReadModel) => db.items.listing(SOURCE, KEY);

test('a first sync pages to the last page and stores every task, the statuses and the cursor', async () => {
  const db = await memory();
  const newer = task('b', 1, { date_created: at(1), dependencies: [{ task_id: 'b', depends_on: 'a' }], parent: 'a' });
  const { deps, paths } = depsOf(db, { [LIST_PATH]: [LIST], [TASKS]: [page([newer], false), page([task('a', 4)])] });
  assert.deepEqual(await syncScope(deps), { changed: true });
  assert.deepEqual(paths.slice(1).map((p) => [queryOf(p).get('order_by'), queryOf(p).get('page'), queryOf(p).get('date_updated_gt')]), [['created', '0', null], ['created', '1', null]]);
  const values = [{ field: 'Folder', kind: 'option', value: 'Web' }, { field: 'List', kind: 'option', value: 'Sprint' }]; // the store reads them by field name
  assert.deepEqual(db.items.items(SOURCE, ['b']), [{ item: clickupItemOf(SOURCE, KEY, newer).item, values, relations: [], relationsRead: null }]);
  assert.deepEqual(listing(db), ['a', 'b'], 'oldest first');
  assert.deepEqual(db.items.fields(SOURCE, KEY)[0], { name: 'Status', kind: 'option', options: ['to do', 'done'] });
  assert.equal(db.items.cursor(SOURCE, KEY), iso(1), 'the first page\'s: an edit made while later pages were read is newer');
});

test('a round sends the cursor in both queries, stores what changed, removes what was archived and advances the cursor', async () => {
  const db = await seeded([task('a', 1), task('b', 2)]);
  const { deps, paths } = round(db, page([task('c', 6), task('a', 5, { name: 'Renamed' })]), page([task('b', 9, { archived: true })]));
  assert.deepEqual(await syncScope(deps), { changed: true });
  assert.deepEqual(paths.map((p) => ['order_by', 'date_updated_gt', 'archived'].map((k) => queryOf(p).get(k))), [['updated', at(2), null], ['updated', at(2), 'true']]);
  assert.deepEqual(listing(db), ['a', 'c']);
  assert.deepEqual(db.items.items(SOURCE, ['a', 'b']).map((s) => s.item.data.title), ['Renamed']);
  assert.equal(db.items.cursor(SOURCE, KEY), iso(6), 'not the archived task\'s later time');
});

test('a task answered again at the cursor\'s own time changes nothing, and the cursor never goes back', async () => {
  const db = await seeded([task('a', 1), task('b', 2)]);
  const before = snapshot(db);
  assert.deepEqual(await syncScope(round(db, page([task('b', 2)])).deps), { changed: false });
  assert.deepEqual(await syncScope(round(db, page([task('a', 1)])).deps), { changed: false });
  assert.deepEqual(await syncScope(round(db, page([])).deps), { changed: false });
  assert.deepEqual(snapshot(db), before);
});

test('a round\'s cursor is its first page\'s, whatever a later page answers', async () => {
  const db = await seeded([task('a', 1)]);
  const { deps } = depsOf(db, { [TASKS]: [page([task('b', 3)], false), page([task('c', 8)]), page([])] });
  await syncScope(deps);
  assert.equal(db.items.cursor(SOURCE, KEY), iso(3));
});

test('a task in both answers of a round is archived, and an archived one stored under another scope stays', async () => {
  const db = await seeded([task('a', 1)]);
  writeItem(db, clickupItemOf(SOURCE, 'list:902', task('d', 1)));
  assert.deepEqual(await syncScope(round(db, page([task('b', 3)]), page([task('b', 4), task('d', 4)])).deps), { changed: false }, 'b is never written');
  assert.deepEqual(listing(db), ['a']);
  assert.deepEqual(db.items.items(SOURCE, ['b', 'd']).map((s) => s.item.nodeId), ['d']);
});

test('a pass stores a dependency added with no change of date_updated, and re-reads the statuses', async () => {
  const db = await seeded([task('a', 1), task('b', 1)]);
  const statuses = [...LIST.statuses, { status: 'review', type: 'custom', orderindex: 0 }];
  assert.deepEqual(await run(db, [page([task('a', 1, { dependencies: [{ task_id: 'a', depends_on: 'b' }] }), task('b', 1)])], { ...LIST, statuses }), { changed: true });
  assert.deepEqual(db.items.items(SOURCE, ['a'])[0]?.item.data.dependencies, [{ taskId: 'a', dependsOn: 'b' }]);
  assert.deepEqual(db.items.fields(SOURCE, KEY)[0]?.options, ['to do', 'review', 'done']);
  assert.equal(db.items.cursor(SOURCE, KEY), iso(1));
});

test('a pass that finds what is stored changes nothing and leaves a good cursor alone', async () => {
  const db = await seeded([task('a', 5)]);
  db.items.setCursor(SOURCE, KEY, iso(3));
  assert.deepEqual(await run(db, [page([task('a', 5)])]), { changed: false });
  assert.equal(db.items.cursor(SOURCE, KEY), iso(3));
});

test('a cursor that does not parse runs a pass and is replaced', async () => {
  const db = await seeded([task('a', 1)]);
  db.items.setCursor(SOURCE, KEY, 'yesterday');
  await syncScope(depsOf(db, { [LIST_PATH]: [LIST], [TASKS]: [page([task('a', 2)])] }).deps);
  assert.equal(db.items.cursor(SOURCE, KEY), iso(2));
});

test('a pass removes a task one page no longer answers, with no second listing', async () => {
  const db = await seeded([task('a', 1), task('b', 1)]);
  assert.deepEqual(await run(db, [page([task('a', 1)])]), { changed: true });
  assert.deepEqual([listing(db), db.items.items(SOURCE, ['b'])], [['a'], []]);
});

test('over several pages a missing task is removed only when a second listing misses it too', async () => {
  const db = await seeded([task('a', 1), task('b', 1), task('c', 1), task('d', 1)]);
  const first = [page([task('a', 1)], false), page([task('d', 1)])]; // b left, c slid over the page boundary
  const second = [page([task('a', 1), task('c', 1)], false), page([task('d', 2, { name: 'Renamed' })])];
  await run(db, [...first, ...second]);
  assert.deepEqual(listing(db), ['a', 'c', 'd']);
  assert.equal(db.items.items(SOURCE, ['d'])[0]?.item.data.title, 'Renamed', 'the second listing is the later read');
});

test('a task that slid onto a page already read, leaving the last one empty, is not removed', async () => {
  const db = await seeded([task('a', 1), task('b', 1)]);
  await run(db, [page([task('a', 1)], false), page([], false), page([task('a', 1), task('b', 1)])]);
  assert.deepEqual(listing(db), ['a', 'b']);
});

test('an empty listing, first or second, removes nothing, and an empty pass keeps the custom fields', async () => {
  const db = await seeded([task('a', 1, { custom_fields: [{ id: 'f1', name: 'Size', type: 'number', value: 3 }] }), task('b', 1)]);
  const before = snapshot(db);
  assert.deepEqual(await run(db, [page([])]), { changed: false });
  assert.deepEqual(snapshot(db), before);
  await run(db, [page([task('a', 1)], false), page([task('c', 1)]), page([])]);
  assert.deepEqual(listing(db), ['a', 'b', 'c']);
});

test('a task stored after the pass began is not removed', async () => {
  const db = await seeded([task('a', 1)]);
  const during = () => {
    writeItem(db, clickupItemOf(SOURCE, KEY, task('b', 9)), 'write');
    return page([task('a', 1)]);
  };
  await run(db, [during]);
  assert.deepEqual(listing(db), ['a', 'b']);
});

test('a task another scope took over while the pass read is not removed', async () => {
  const db = await seeded([task('a', 1), task('b', 1)]);
  const during = () => {
    writeItem(db, clickupItemOf(SOURCE, 'list:902', task('b', 9)));
    return page([task('a', 1)]);
  };
  await run(db, [during]);
  assert.deepEqual(listing(db), ['a']);
  assert.equal(db.items.items(SOURCE, ['b'])[0]?.item.scope, 'list:902');
});

test('a lost scope is stamped once and keeps its rows; a live one clears the stamp', async () => {
  const db = await seeded([task('a', 1)]);
  const rows = snapshot(db).rows;
  const lose = (list: unknown) => passScope(depsOf(db, { [LIST_PATH]: [list] }).deps); // no listing is asked: it would be an unexpected path
  assert.equal(lostReason(db, SOURCE, KEY), undefined);
  assert.deepEqual(await lose({ ...LIST, archived: true }), { changed: true });
  assert.deepEqual([lostReason(db, SOURCE, KEY), db.scope(SOURCE, KEY, 'lost')?.syncedAt], ['archived', new Date(NOW).toISOString()]);
  assert.deepEqual(await lose({ ...LIST, archived: true }), { changed: false });
  assert.deepEqual(await lose(new ClickupHttpError(404)), { changed: true });
  assert.equal(lostReason(db, SOURCE, KEY), 'deleted');
  assert.deepEqual(snapshot(db).rows, rows);
  assert.deepEqual(await run(db, [page([task('a', 1)])]), { changed: true });
  assert.equal(lostReason(db, SOURCE, KEY), undefined);
  assert.deepEqual(await run(db, [page([task('a', 1)])]), { changed: false });
});

test('a rate limit from any page, and a task of the wrong shape, leave everything as it was', async () => {
  const db = await seeded([task('a', 1), task('b', 1)]);
  const before = snapshot(db);
  const changedPage = page([task('a', 7, { name: 'Renamed' })], false);
  const isLimited = (err: unknown): boolean => err === limited;
  await assert.rejects(syncScope(depsOf(db, { [TASKS]: [changedPage, limited] }).deps), isLimited);
  await assert.rejects(syncScope(round(db, page([task('a', 7)]), limited).deps), isLimited);
  await assert.rejects(run(db, [changedPage, limited]), isLimited);
  await assert.rejects(run(db, [changedPage, page([task('c', 7)]), limited]), isLimited, 'in the second listing');
  await assert.rejects(run(db, [], limited), isLimited, 'in the scope\'s own read');
  await assert.rejects(run(db, [page([task('a', 7), { id: 'c' }])]), WireError);
  assert.deepEqual(snapshot(db), before);
});

test('a scope out of reach reaches the caller and stamps nothing', async () => {
  const db = await seeded([task('a', 1)]);
  const unreachable = new ClickupHttpError(401, 'OAUTH_027');
  await assert.rejects(run(db, [], unreachable), (err) => err === unreachable);
  assert.equal(lostReason(db, SOURCE, KEY), undefined);
});

test('a Space stores the union of its Lists\' statuses, and each row its own status', async () => {
  const db = await memory();
  const inherited = [{ status: 'to do', type: 'open', orderindex: 0 }];
  const space: ClickupScope = { kind: 'space', id: '701' };
  const { deps } = depsOf(db, {
    '/v2/space/701': [{ id: '701', name: 'Product', statuses: inherited }],
    '/v2/space/701/folder': [{ folders: [{ id: '801', name: 'Web', lists: [{ id: '901', name: 'Sprint', override_statuses: true, statuses: LIST.statuses }] }] }],
    '/v2/space/701/list': [{ lists: [{ id: '902', name: 'Inbox', override_statuses: false }] }],
    [TASKS]: [page([task('a', 1, { status: { status: 'Done', type: 'closed' } })])],
  }, space);
  await passScope(deps);
  assert.deepEqual(db.items.fields(SOURCE, 'space:701')[0]?.options, ['to do', 'done']);
  const { status, statusType } = db.items.items(SOURCE, ['a'])[0].item.data;
  assert.deepEqual([status, statusType], ['Done', 'closed']);
});

test('the listing is by creation time, then id', async () => {
  const db = await seeded([task('c', 1), task('a', 1), task('b', 9, { date_created: at(-5) })]);
  assert.deepEqual(listing(db), ['b', 'a', 'c']);
});
