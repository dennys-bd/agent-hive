import type { ReadModel } from '../read-model/db.js';
import type { JsonValue, SourceItem } from '../read-model/source-items.js';
import type { BlockerRef, ItemBlockers } from '../types.js';
import { byText } from './clickup-item.js';
import { dependenciesAt, isDoneType, shownId, storedOutside } from './clickup-outside.js';
import { scopeItems } from './item-sync.js';

// Blockers from a ClickUp task's dependencies (#1255): what a task shows and what gates its start. A dependency names the other task only by
// id; its title and whether it is done come from what the read model knows of it. Linked tasks never block and stay out

/** What a dependency needs of the other task. */
export interface OtherTask { key: string; title: string; isDone: boolean }
/** undefined when nothing is known of it: it shows by id, and holds. */
export type OtherOf = (id: string) => OtherTask | undefined;
export const NO_OTHERS: OtherOf = () => undefined;
/** The rows of one account, and the scope whose listing is read. */
export interface RowsStore { db: Pick<ReadModel, 'items' | 'transaction' | 'scope' | 'setScope'>; source: string; scope: string }

const FOUND_MAX = 8; // the add row's list (#57), as GitHub's and Jira's

const titleOf = ({ data }: SourceItem): string => (typeof data.title === 'string' ? data.title : '');
const otherOfRow = (row: SourceItem): OtherTask => ({ key: row.key, title: titleOf(row), isDone: isDoneType(row.data.statusType) });
const refOf = (id: string, other: OtherTask | undefined): BlockerRef => ({ id: other?.key ?? shownId(id), title: other?.title ?? '', state: other?.isDone === true ? 'closed' : 'open' });

/** Every task these dependencies name, each once: the ids one store read asks for. */
export const otherIds = (dependencies: readonly JsonValue[]): string[] =>
  [...new Set(dependencies.flatMap((value) => dependenciesAt(value).flatMap((d) => [d.taskId, d.dependsOn])))];

/** The other tasks from one read of the rows and one of the snapshot. The scope's own row first. A deleted one beats a row of another scope,
 * whose pass has not missed it yet; otherwise the newer of the two, and the snapshot on a tie, since only it knows a task was archived. */
export function othersOf(store: RowsStore | undefined, ids: readonly string[]): OtherOf {
  if (store === undefined || ids.length === 0) return NO_OTHERS;
  const rows = new Map(store.db.items.items(store.source, ids).map(({ item }): [string, SourceItem] => [item.nodeId, item]));
  const outside = storedOutside(store);
  return (id) => {
    const row = rows.get(id);
    const entry = outside.get(id);
    if (row === undefined) return entry;
    const isRowFirst = row.scope === store.scope || entry === undefined || (!entry.isGone && row.updatedAt > entry.updatedAt);
    return isRowFirst ? otherOfRow(row) : entry;
  };
}

/** A task's blockers from its dependencies, as a row's data holds them and in their order. */
export function blockersOf(id: string, dependencies: unknown, otherOf: OtherOf): ItemBlockers {
  const read = dependenciesAt(dependencies);
  const refs = (ids: readonly string[]): BlockerRef[] => [...new Set(ids)].map((other) => refOf(other, otherOf(other)));
  return { blockedBy: refs(read.filter((d) => d.taskId === id).map((d) => d.dependsOn)), blocking: refs(read.filter((d) => d.dependsOn === id).map((d) => d.taskId)) };
}

/** The add row's suggestions (#57): the scope's stored tasks whose title, custom id or internal id holds the text, case-blind, open and closed,
 * the latest updated first. Never a call to ClickUp, whose API has no search by text. */
export function findBlockers(store: RowsStore | undefined, itemId: string, text: string): BlockerRef[] {
  const needle = text.trim().toLowerCase();
  if (store === undefined || needle === '') return [];
  const holds = (row: SourceItem): boolean => [titleOf(row), row.key, row.nodeId].some((t) => t.toLowerCase().includes(needle));
  return scopeItems(store.db, store.source, store.scope).filter((row) => row.nodeId !== itemId && holds(row))
    .sort((a, b) => byText(b.updatedAt, a.updatedAt)).slice(0, FOUND_MAX).map((row) => refOf(row.nodeId, otherOfRow(row)));
}
