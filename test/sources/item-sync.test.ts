import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openReadModel, type ReadModel } from '../../src/read-model/db.js';
import { type ItemRows, scopeItems, valuesSigOf, writeFields, writeItem, writeListing } from '../../src/sources/item-sync.js';

const SOURCE = 'tracker:1';
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-01T10:05:00.000Z';
const memory = async (): Promise<ReadModel> => (await openReadModel(':memory:', { now: () => Date.parse(T2) })).db;
const rows = (nodeId: string, scope = 'a', updatedAt = T1, value = 'x'): ItemRows => {
  const values = [{ field: 'Team', kind: 'text' as const, value }];
  return {
    item: { source: SOURCE, nodeId, scope, key: nodeId, updatedAt, valuesSig: valuesSigOf(values), parentId: null, parentKey: null, parentTitle: null, contentId: null, data: {} },
    values,
  };
};
const descending = (a: { key: string }, b: { key: string }): number => Number(a.key < b.key) - Number(a.key > b.key);

test('writeItem answers whether it wrote, and an older read never replaces the values', async () => {
  const db = await memory();
  assert.equal(writeItem(db, rows('1', 'a', T2, 'new')), true);
  assert.equal(writeItem(db, rows('1', 'a', T2, 'new')), false, 'an identical row');
  assert.equal(writeItem(db, rows('1', 'a', T1, 'old')), false, 'an older one');
  assert.deepEqual(db.items.items(SOURCE, ['1'])[0]?.values, [{ field: 'Team', kind: 'text', value: 'new' }]);
});

test('writeListing keeps the scope\'s items in the given order and answers whether it changed', async () => {
  const db = await memory();
  for (const r of [rows('1'), rows('2'), rows('3', 'b')]) writeItem(db, r);
  assert.equal(writeListing(db, SOURCE, 'a', descending), true);
  assert.deepEqual(db.items.listing(SOURCE, 'a'), ['2', '1'], 'another scope\'s item is not in it');
  assert.equal(writeListing(db, SOURCE, 'a', descending), false);
});

test('an item another scope took over leaves this scope\'s items', async () => {
  const db = await memory();
  writeItem(db, rows('1'));
  writeListing(db, SOURCE, 'a', descending);
  writeItem(db, rows('1', 'b', T2));
  assert.deepEqual(scopeItems(db, SOURCE, 'a'), []);
});

test('writeFields writes only what differs', async () => {
  const db = await memory();
  const fields = [{ name: 'Status', kind: 'option', options: ['To do'] }];
  assert.equal(writeFields(db, SOURCE, 'a', fields), true);
  assert.equal(writeFields(db, SOURCE, 'a', fields), false);
  assert.deepEqual(db.items.fields(SOURCE, 'a'), fields);
});

test('the values signature does not depend on the order of the fields', () => {
  const a = { field: 'A', kind: 'text' as const, value: '1' };
  const b = { field: 'B', kind: 'text' as const, value: '2' };
  assert.equal(valuesSigOf([b, a]), valuesSigOf([a, b]));
});
