import type { ReadModel } from '../read-model/db.js';
import type { UpsertOrigin } from '../read-model/rows.js';
import type { SourceField, SourceItem, SourceItemValue } from '../read-model/source-items.js';

// What every tracker's sync writes a scope with (#1246): Jira's and ClickUp's differ in what they read, never in how a row is kept

export interface ItemRows { item: SourceItem; values: SourceItemValue[] }
export type ItemsDb = Pick<ReadModel, 'items' | 'transaction'>;
export type CompareItems = (a: SourceItem, b: SourceItem) => number;

// A consistent comparator: a multi-valued field has several rows of one field, and the sort is stable for them
const byField = (a: SourceItemValue, b: SourceItemValue): number => Number(a.field > b.field) - Number(a.field < b.field);
/** The replace rule's column for the values, which live in a table of their own. */
export const valuesSigOf = (values: readonly SourceItemValue[]): string => JSON.stringify([...values].sort(byField));

/** Every stored item whose scope is this one: an item moved to another scope keeps its row under that one's. */
export function scopeItems(db: ItemsDb, source: string, scope: string): SourceItem[] {
  const ids = [...db.items.listing(source, scope), ...db.items.unlisted(source, scope)];
  return db.items.items(source, ids).map((r) => r.item).filter((item) => item.scope === scope);
}

/** Rebuilt from the store, so the order never depends on which rows a round answered. Whether it changed. */
export function writeListing(db: ItemsDb, source: string, scope: string, compare: CompareItems): boolean {
  const next = scopeItems(db, source, scope).sort(compare).map((item) => item.nodeId);
  if (JSON.stringify(next) === JSON.stringify(db.items.listing(source, scope))) return false;
  db.items.setListing(source, scope, next);
  return true;
}

// Values only when the upsert wrote: a page read before a write cannot undo it through the side table. origin: the adapter's reads are writes (#820)
export function writeItem(db: ItemsDb, { item, values }: ItemRows, origin: UpsertOrigin = 'sync'): boolean {
  if (!db.items.upsertItem(item, origin)) return false;
  db.items.setValues(item.source, item.nodeId, values);
  return true;
}

/** Whether the fields differ from the stored ones: a new status is a new column, so it is a change the round must emit. */
export function writeFields(db: ItemsDb, source: string, scope: string, fields: readonly SourceField[]): boolean {
  if (JSON.stringify(fields) === JSON.stringify(db.items.fields(source, scope))) return false;
  db.items.setFields(source, scope, fields);
  return true;
}
