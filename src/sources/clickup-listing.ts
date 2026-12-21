import { matchesRules } from '../task-filter.js';
import type { Citation } from '../tasks.js';
import type { Item, SourceConfig, SourceItem } from '../types.js';
import { relationsOf } from './clickup-links.js';
import { blockersOf, type OtherOf, otherIds, othersOf, type RowsStore } from './clickup-relations.js';
import { openBlockers } from './jira-relations.js';
import { facetsOf, type StoredRow, textOf, withTaskProps } from './item-listing.js';

export type ClickupSourceConfig = Extract<SourceConfig, { type: 'clickup' }>;

/** The columns the stages cite, by their lowercase name: ClickUp ignores a status's case, and the Hive compares columns exactly. */
export type Columns = ReadonlyMap<string, string>;
export const columnsOf = (cited: readonly Citation[]): Columns => new Map(cited.map(({ column }) => [column.toLowerCase(), column]));

export const taskUrl = (id: string): string => `https://app.clickup.com/t/${id}`;

/** A stored task as the Hive's, its status in the config's spelling when a stage cites it. Its blockers on every task (#1255), empty lists
 * included, so the section shows; blockedBy only when one is open. Its linked tasks as relations (#1257), [] included, so the section shows; its tree is node 4's. */
export function taskOf(stored: StoredRow, source: Pick<ClickupSourceConfig, 'taskProps'>, columns: Columns, otherOf: OtherOf): SourceItem {
  const { item: row } = stored;
  const createdAt = textOf(row.data.createdAt);
  const status = textOf(row.data.status);
  const blockers = blockersOf(row.nodeId, row.data.dependencies, otherOf);
  const blockedBy = openBlockers(blockers);
  const item: Item = {
    itemId: row.nodeId, id: row.key, title: textOf(row.data.title), body: textOf(row.data.body), url: taskUrl(row.nodeId),
    facets: facetsOf(stored), ...(createdAt === '' ? {} : { createdAt }), blockers, ...(blockedBy.length > 0 ? { blockedBy } : {}),
    relations: relationsOf(row.data.linkedIds, otherOf),
  };
  return { item: withTaskProps(item, stored, source.taskProps), column: columns.get(status.toLowerCase()) ?? status };
}

const isCited = (task: SourceItem, columns: Columns): boolean => columns.has(task.column.toLowerCase());

/** The scope's stored tasks in a cited column, in the listing's order. The other tasks of every dependency come from one store read, not one
 * per task. */
export function listedTasks(store: RowsStore, source: Pick<ClickupSourceConfig, 'taskProps'>, columns: Columns): SourceItem[] {
  const { items } = store.db;
  const stored = items.items(store.source, items.listing(store.source, store.scope));
  const otherOf = othersOf(store, otherIds(stored.map((s) => s.item.data.dependencies), stored.map((s) => s.item.data.linkedIds)));
  return stored.map((s) => taskOf(s, source, columns, otherOf)).filter((task) => isCited(task, columns));
}

/** Whether listItems lists a task: its status a cited column and the source's filter passed, `@me` read as the stored name. */
export const isListed = (task: SourceItem, source: Pick<ClickupSourceConfig, 'filter'>, columns: Columns, me: string | undefined): boolean =>
  isCited(task, columns) && matchesRules(source.filter, task.item, me);
