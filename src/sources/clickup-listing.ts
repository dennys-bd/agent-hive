import type { SourceItems } from '../read-model/source-items.js';
import { matchesRules } from '../task-filter.js';
import type { Citation } from '../tasks.js';
import type { ClickupSourceFields, Item, SourceConfig, SourceItem } from '../types.js';
import { facetsOf, type StoredRow, textOf, withTaskProps } from './item-listing.js';

// TEMPORARY: Task 5 makes this Extract<SourceConfig, { type: 'clickup' }>, the same type, once SourceFields has the member
export type ClickupSourceConfig = ClickupSourceFields & Pick<SourceConfig, 'name' | 'qualifyId' | 'prefix'>;

/** The columns the stages cite, by their lowercase name: ClickUp ignores a status's case, and the Hive compares columns exactly. */
export type Columns = ReadonlyMap<string, string>;
export const columnsOf = (cited: readonly Citation[]): Columns => new Map(cited.map(({ column }) => [column.toLowerCase(), column]));

export const taskUrl = (id: string): string => `https://app.clickup.com/t/${id}`;

/** A stored task as the Hive's, its status in the config's spelling when a stage cites it. Its tree, blockers and relations are node 4's. */
export function taskOf(stored: StoredRow, source: Pick<ClickupSourceConfig, 'taskProps'>, columns: Columns): SourceItem {
  const { item: row } = stored;
  const createdAt = textOf(row.data.createdAt);
  const status = textOf(row.data.status);
  const item: Item = {
    itemId: row.nodeId, id: row.key, title: textOf(row.data.title), body: textOf(row.data.body), url: taskUrl(row.nodeId),
    facets: facetsOf(stored), ...(createdAt === '' ? {} : { createdAt }),
  };
  return { item: withTaskProps(item, stored, source.taskProps), column: columns.get(status.toLowerCase()) ?? status };
}

const isCited = (task: SourceItem, columns: Columns): boolean => columns.has(task.column.toLowerCase());

/** The scope's stored tasks in a cited column, in the listing's order. */
export const listedTasks = (
  items: Pick<SourceItems, 'listing' | 'items'>, rows: string, scope: string, source: Pick<ClickupSourceConfig, 'taskProps'>, columns: Columns,
): SourceItem[] => items.items(rows, items.listing(rows, scope)).map((stored) => taskOf(stored, source, columns)).filter((task) => isCited(task, columns));

/** Whether listItems lists a task: its status a cited column and the source's filter passed, `@me` read as the stored name. */
export const isListed = (task: SourceItem, source: Pick<ClickupSourceConfig, 'filter'>, columns: Columns, me: string | undefined): boolean =>
  isCited(task, columns) && matchesRules(source.filter, task.item, me);
