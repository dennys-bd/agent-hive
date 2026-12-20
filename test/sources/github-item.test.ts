import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openReadModel } from '../../src/read-model/db.js';
import type { ItemStore } from '../../src/read-model/items.js';
import type { RefetchOutcome } from '../../src/read-model/loop.js';
import type { IssueRow } from '../../src/read-model/rows.js';
import { closeIssue, readOneItem, type ItemReadContext } from '../../src/sources/github-item.js';
import type { GhItemFieldsNode, GhItemNode } from '../../src/sources/github-queries.js';
import { statusOf } from '../../src/sources/github-tree.js';
import { parseConfig } from '../../src/config.js';
import { createSource, sourceSpec } from '../../src/source.js';
import type { Gql, TaskFilter } from '../../src/types.js';
import { combConfig, FILTER, fakeGql } from '../fakes.js';
import { ISSUE_ROW, issueRow, itemNode, SOURCE as ROWS, T1 } from '../read-model/fixtures.js';

// #567: one item past the listing. The context's entry and isListed stand in for the adapter's (the adapter's own are tested below)
const URL1 = 'https://github.com/acme/r/issues/1';
const URL12 = 'https://github.com/acme/hive/issues/12';
const names = (calls: { name: string }[]): string[] => calls.map((c) => c.name);
const on = (node: GhItemNode, projectId = 'PVT_1'): GhItemFieldsNode => ({ ...node, project: { id: projectId } });
const ISSUE1 = { itemId: 'PVTI_1', id: '1', title: 'T1', body: 'body 1', url: URL1, createdAt: T1 };

function ctxOf(gql: Gql, extra: Partial<ItemReadContext> = {}): ItemReadContext {
  return {
    gql, projectId: 'PVT_1', isListed: () => true,
    entry: async (node) => { const column = statusOf(node); return column === undefined ? undefined : { item: { ...ISSUE1, itemId: node.id }, column }; },
    ...extra,
  };
}

async function modelStore(outcome: RefetchOutcome, rows: IssueRow[] = []): Promise<{ store: ItemStore; asked: string[] }> {
  const { db } = await openReadModel(':memory:');
  for (const row of rows) db.upsertIssue(row, 'sync');
  const asked: string[] = [];
  const refetch = async (repository: string, number: number): Promise<RefetchOutcome> => { asked.push(`${repository}#${number}`); return outcome; };
  return { asked, store: { db, source: async () => ROWS, notify: () => undefined, refetch } };
}

test('an open issue on the Project answers listing or filter as isListed says, with the entry (#567)', async () => {
  const { gql, calls } = fakeGql({ itemFields: { node: on(itemNode(1, 'Done')) } });
  assert.deepEqual(await readOneItem(ctxOf(gql), 'PVTI_1', URL1), { reason: 'listing', entry: { item: ISSUE1, column: 'Done' } });
  assert.deepEqual(await readOneItem(ctxOf(gql, { isListed: () => false }), 'PVTI_1', URL1), { reason: 'filter', entry: { item: ISSUE1, column: 'Done' } });
  assert.deepEqual(names(calls), ['itemFields', 'itemFields']);
});

test('a closed issue on the Project answers closed with its column, before any entry (#567)', async () => {
  const { gql } = fakeGql({ itemFields: { node: on(itemNode(1, 'Done', T1, { state: 'CLOSED' })) } });
  const entry = async (): Promise<undefined> => { throw new Error('a closed item builds no entry'); };
  assert.deepEqual(await readOneItem(ctxOf(gql, { entry }), 'PVTI_1', URL1), { reason: 'closed', item: ISSUE1, column: 'Done' });
});

test('an open issue on the Project with no Status value answers project (#567)', async () => {
  const { gql } = fakeGql({ itemFields: { node: on(itemNode(1, 'Ready', T1, {}, { fieldValueByName: null })) } });
  assert.deepEqual(await readOneItem(ctxOf(gql), 'PVTI_1', URL1), { reason: 'project', item: ISSUE1 });
});

test('a draft node, and a malformed url off the Project, answer gone with no issue read (#567)', async () => {
  const draft = fakeGql({ itemFields: { node: on(itemNode(1, 'Ready', T1, { __typename: 'DraftIssue' })) } });
  assert.deepEqual(await readOneItem(ctxOf(draft.gql), 'PVTI_1', URL1), { reason: 'gone' });
  const malformed = fakeGql({ itemFields: { node: null } });
  assert.deepEqual(await readOneItem(ctxOf(malformed.gql), 'PVTI_1', 'https://github.com/acme/hive/pull/12'), { reason: 'gone' });
  for (const url of ['https://github.com/../x/issues/12', 'https://github.com/acme/./issues/12', 'https://github.com/acme/hive/issues/1234567890']) {
    assert.deepEqual(await readOneItem(ctxOf(malformed.gql), 'PVTI_1', url), { reason: 'gone' }, url);
  }
  assert.deepEqual(names(malformed.calls), ['itemFields', 'itemFields', 'itemFields', 'itemFields']);
});

test('off the Project with a store: the refetch of owner/repo and the number, then the row answers project or closed under the passed itemId (#567)', async () => {
  for (const node of [null, on(itemNode(1, 'Ready'), 'PVT_other')]) {
    const { gql, calls } = fakeGql({ itemFields: { node } });
    const open = await modelStore('changed', [issueRow(12, T1, { state: 'open', closedAt: null })]);
    assert.deepEqual(await readOneItem(ctxOf(gql, { store: open.store }), 'PVTI_1', URL12), {
      reason: 'project', item: { itemId: 'PVTI_1', id: '12', title: 'T12', body: 'b', url: URL12, createdAt: ISSUE_ROW.createdAt },
    });
    assert.deepEqual(open.asked, ['acme/hive#12']);
    assert.deepEqual(names(calls), ['itemFields'], 'never the listing, never the issue query');
  }
  const { gql } = fakeGql({ itemFields: { node: null } });
  const closed = await modelStore('unchanged', [ISSUE_ROW]);
  assert.equal((await readOneItem(ctxOf(gql, { store: closed.store }), 'PVTI_1', URL12)).reason, 'closed');
  const cooled = await modelStore('skipped', [issueRow(12, T1, { state: 'open', closedAt: null })]);
  assert.equal((await readOneItem(ctxOf(gql, { store: cooled.store }), 'PVTI_1', URL12)).reason, 'project', 'the cooldown reads the row');
});

test('off the Project with a store: the refetch\'s gone answers gone; no row after a skipped refetch reads the wire; failed rejects (#567)', async () => {
  const { gql } = fakeGql({ itemFields: { node: null } });
  assert.deepEqual(await readOneItem(ctxOf(gql, { store: (await modelStore('gone', [ISSUE_ROW])).store }), 'PVTI_1', URL12), { reason: 'gone' });
  const open = { repository: { issue: { number: 12, title: 'T12', body: 'b', url: URL12, state: 'OPEN', createdAt: T1 } } };
  const wire = fakeGql({ itemFields: { node: null }, issueByNumber: [open, { repository: { issue: null } }] });
  const skipped = (await modelStore('skipped')).store;
  assert.equal((await readOneItem(ctxOf(wire.gql, { store: skipped }), 'PVTI_1', URL12)).reason, 'project', 'a transient skip never answers gone');
  assert.deepEqual(await readOneItem(ctxOf(wire.gql, { store: skipped }), 'PVTI_1', URL12), { reason: 'gone' }, 'gone only when the wire says so');
  await assert.rejects(readOneItem(ctxOf(gql, { store: (await modelStore('failed')).store }), 'PVTI_1', URL12), /acme\/hive#12 could not be read/);
});

test('off the Project without a store, or with a store with no login: one ISSUE_BY_NUMBER call; open, closed, null (#567)', async () => {
  const issue = (state: string) => ({ repository: { issue: { number: 12, title: 'T12', body: 'b', url: URL12, state, createdAt: T1 } } });
  const noLogin = { ...(await modelStore('changed')).store, source: async () => undefined };
  for (const store of [undefined, noLogin]) {
    const { gql, calls } = fakeGql({ itemFields: { node: null }, issueByNumber: [issue('OPEN'), issue('CLOSED'), { repository: { issue: null } }] });
    const ctx = ctxOf(gql, store === undefined ? {} : { store });
    const item = { itemId: 'PVTI_1', id: '12', title: 'T12', body: 'b', url: URL12, createdAt: T1 };
    assert.deepEqual(await readOneItem(ctx, 'PVTI_1', URL12), { reason: 'project', item });
    assert.deepEqual(await readOneItem(ctx, 'PVTI_1', URL12), { reason: 'closed', item });
    assert.deepEqual(await readOneItem(ctx, 'PVTI_1', URL12), { reason: 'gone' });
    assert.deepEqual(calls.filter((c) => c.name === 'issueByNumber').map((c) => c.variables), Array(3).fill({ owner: 'acme', name: 'hive', number: 12 }));
  }
});

// The adapter's own entry and filtering (#567): what the context above stood in for
const OPTIONS = ['Ready', 'In progress', 'In review', 'Done'].map((name) => ({ id: `O_${name}`, name })); // Done: no stage cites it
const FIELDS = { repositoryOwner: { projectV2: { id: 'PVT_1', field: { id: 'F_status', options: OPTIONS } } } };
const page = (nodes: GhItemNode[]): unknown => ({ rateLimit: { limit: 5000, remaining: 4000, resetAt: T1 }, repositoryOwner: { projectV2: { fields: { nodes: [] }, items: { pageInfo: { hasNextPage: false }, nodes } } } });
const specWith = (source: Record<string, unknown> = {}) => {
  const c = parseConfig(combConfig({ source: { type: 'github', owner: 'acme', number: 6, filter: FILTER, ...source } }));
  return sourceSpec(c, c.comb.sources[0]);
};
const HIVE: TaskFilter = [{ field: 'label', op: 'any', values: ['hive'] }];
const BLOCKED_9 = { blockedBy: { nodes: [{ number: 9, title: 'T9', state: 'OPEN', repository: { nameWithOwner: 'acme/r' } }] } };
// The relations query answers an issue per alias; a blocked rule reads it joined with the node's own blockedBy (#441, #282)
const RELATIONS_OF_1 = { i0: { issue: { blocking: { nodes: [] } } } };
const EPIC = { subIssuesSummary: { total: 1, completed: 0 }, subIssues: { nodes: [{ id: 'I_2', number: 2, state: 'OPEN' as const }] } };

async function adapterItem(spec: ReturnType<typeof specWith>, node: GhItemNode) {
  const fake = fakeGql({ fields: FIELDS, itemFields: { node: on(node) }, relations: RELATIONS_OF_1 });
  const source = createSource(spec, { gql: fake.gql });
  await source.resolveFields();
  return { read: await source.item('PVTI_1', URL1), calls: names(fake.calls) };
}

test('item answers listing with the entry listItems gives for that item, from one item read and its relations, never the listing (#567)', async () => {
  const node = itemNode(1, 'Ready');
  const fake = fakeGql({ fields: FIELDS, items: page([node]), itemFields: { node: on(node) }, relations: RELATIONS_OF_1 });
  const source = createSource(specWith(), { gql: fake.gql });
  await source.resolveFields();
  const [listed] = await source.listItems();
  fake.calls.length = 0;
  assert.deepEqual(await source.item('PVTI_1', URL1), { reason: 'listing', entry: listed });
  assert.deepEqual(names(fake.calls), ['itemFields', 'relations']);
});

test('item answers listing in an uncited column, with that column (#567)', async () => {
  const { read, calls } = await adapterItem(specWith(), itemNode(1, 'Done'));
  assert.equal(read.reason, 'listing');
  assert.equal('entry' in read ? read.entry.column : undefined, 'Done');
  assert.ok(!calls.includes('items'));
});

test('item answers filter for a node the other rules reject, one a blocked rule rejects, and an epic under hide; each keeps its entry (#567)', async () => {
  const cases: [ReturnType<typeof specWith>, GhItemNode][] = [
    [specWith({ filter: HIVE }), itemNode(1, 'Ready')],
    [specWith({ filter: [{ field: 'blocked', op: 'none' }] }), itemNode(1, 'Ready', T1, BLOCKED_9)],
    [specWith({ epics: 'hide' }), itemNode(1, 'Ready', T1, EPIC)],
  ];
  for (const [spec, node] of cases) {
    const { read, calls } = await adapterItem(spec, node);
    assert.equal(read.reason, 'filter');
    assert.equal('entry' in read ? read.entry.item.itemId : undefined, 'PVTI_1');
    assert.ok(!calls.includes('items'));
  }
  const shown = await adapterItem(specWith({ epics: 'show' }), itemNode(1, 'Ready', T1, EPIC));
  assert.equal(shown.read.reason, 'listing');
  assert.ok('entry' in shown.read && shown.read.entry.item.epic !== undefined, 'under show the epic is stamped, as the poll stamps it');
});

test('item answers closed with its column for a closed issue on the Project, with no relations query (#567)', async () => {
  const { read, calls } = await adapterItem(specWith(), itemNode(1, 'Done', T1, { state: 'CLOSED' }));
  assert.deepEqual(read, { reason: 'closed', item: ISSUE1, column: 'Done' });
  assert.deepEqual(calls, ['fields', 'itemFields']);
});

test('item before resolveFields rejects, as fieldsOf does (#567)', async () => {
  await assert.rejects(createSource(specWith(), { gql: fakeGql({}).gql }).item('PVTI_1', URL1), /source not resolved/);
});

// #1282: a Project workflow can close the issue before the Hive's own close lands; GitHub then refuses it, and the issue is closed all the same
const REFUSED = new Error('Could not close the issue.');
const refusing = (live: Record<string, unknown>): ReturnType<typeof fakeGql> => {
  const fake = fakeGql(live);
  const gql: Gql = async (query, variables) => {
    const result = fake.gql(query, variables);
    if (fake.calls[fake.calls.length - 1].name === 'closeIssue') throw REFUSED;
    return result;
  };
  return { calls: fake.calls, gql };
};
const live = (state: string | null) => ({ issueByNumber: { repository: { issue: state === null ? null : { number: 1, title: 'T', url: URL1, state } } }, closeIssue: {} });

test('closeIssue (#1282): a close GitHub refuses on an issue that is closed already resolves, and it keeps the reason it was closed with', async () => {
  const { gql, calls } = refusing(live('CLOSED'));
  await closeIssue(gql, 'N1', URL1, { type: 'close', reason: 'wontDo' });
  assert.deepEqual(names(calls), ['closeIssue', 'issueByNumber']);
  assert.deepEqual(calls[0].variables, { issueId: 'N1', stateReason: 'NOT_PLANNED' });
  assert.deepEqual(calls[1].variables, { owner: 'acme', name: 'r', number: 1 });
});

test('closeIssue (#1282): a refused close on an open or missing issue rejects with GitHub\'s own words', async () => {
  for (const state of ['OPEN', null]) await assert.rejects(closeIssue(refusing(live(state)).gql, 'N1', URL1, { type: 'close' }), REFUSED);
});

test('closeIssue (#1282): a refused close whose re-read fails, or whose url names no issue, rejects with the original error', async () => {
  await assert.rejects(closeIssue(refusing({ closeIssue: {} }).gql, 'N1', URL1, { type: 'close' }), REFUSED); // issueByNumber missing: the double rejects
  const { gql, calls } = refusing(live('CLOSED'));
  await assert.rejects(closeIssue(gql, 'N1', 'not a url', { type: 'close' }), REFUSED);
  assert.deepEqual(names(calls), ['closeIssue'], 'no issue to read');
});

test('closeIssue (#1282): an accepted close makes no extra read', async () => {
  const { gql, calls } = fakeGql({ closeIssue: {} });
  await closeIssue(gql, 'N1', URL1, { type: 'close' });
  assert.deepEqual(names(calls), ['closeIssue']);
});
