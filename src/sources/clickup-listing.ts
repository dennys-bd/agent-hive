import type { StoredSourceItem } from '../read-model/source-items.js';
import { matchesRules } from '../task-filter.js';
import type { Citation } from '../tasks.js';
import type { Item, SourceConfig, SourceItem, SourceTree } from '../types.js';
import { relationsOf } from './clickup-links.js';
import { blockersOf, type OtherOf, otherIds, othersOf, type RowsStore } from './clickup-relations.js';
import { clickupLinks, clickupMembers } from './clickup-tree.js';
import type { TreeLinks } from './github-tree.js';
import { openBlockers } from './jira-relations.js';
import { groupUnderParents, isHidden, withTree } from './jira-tree.js';
import { facetsOf, type StoredRow, textOf, withTaskProps } from './item-listing.js';

export type ClickupSourceConfig = Extract<SourceConfig, { type: 'clickup' }>;
/** What a listing reads of the source: its mapping, its subtasks toggle and its epics keys (#1258). */
export type ListedSource = Pick<ClickupSourceConfig, 'taskProps' | 'subtasks' | 'epics' | 'epicFollows' | 'switchAt'>;

/** The columns the stages cite, by their lowercase name: ClickUp ignores a status's case, and the Hive compares columns exactly. */
export type Columns = ReadonlyMap<string, string>;
export const columnsOf = (cited: readonly Citation[]): Columns => new Map(cited.map(({ column }) => [column.toLowerCase(), column]));

export const taskUrl = (id: string): string => `https://app.clickup.com/t/${id}`;

/** A stored task as the Hive's, its status in the config's spelling when a stage cites it. Its blockers on every task (#1255), empty lists
 * included, so the section shows; blockedBy only when one is open. Its linked tasks as relations (#1257), [] included, so the section shows.
 * Its tree is clickup-tree.ts's, read over the whole listing (#1258). */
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

/** Whether the source's filter rejects a task, `@me` read as the stored name: the tree members' `filter` reason (#1258). */
export const isFiltered = (task: SourceItem, source: Pick<ClickupSourceConfig, 'filter'>, me: string | undefined): boolean =>
  !matchesRules(source.filter, task.item, me);

/** Whether listItems lists a task: its status a cited column and the source's filter passed, `@me` read as the stored name. */
export const isListed = (task: SourceItem, source: Pick<ClickupSourceConfig, 'filter'>, columns: Columns, me: string | undefined): boolean =>
  isCited(task, columns) && !isFiltered(task, source, me);

/** The scope's stored rows in the listing's order; none without a store. */
export function storedRows(store: RowsStore | undefined): StoredSourceItem[] {
  if (store === undefined) return [];
  const { items } = store.db;
  return items.items(store.source, items.listing(store.source, store.scope));
}

// Every stored task with its tree (#1258), the links read over all of them before a status or the filter drops one. The other tasks of every
// dependency come from one store read, not one per task
function storedTasks(store: RowsStore, source: ListedSource, columns: Columns): { stored: StoredSourceItem[]; links: Map<string, TreeLinks>; tasks: SourceItem[] } {
  const stored = storedRows(store);
  const otherOf = othersOf(store, otherIds(stored.map((s) => s.item.data.dependencies), stored.map((s) => s.item.data.linkedIds)));
  const links = clickupLinks(stored, source);
  return { stored, links, tasks: stored.map((s) => withTree(taskOf(s, source, columns, otherOf), links.get(s.item.nodeId), source)) };
}

const inColumns = (tasks: readonly SourceItem[], source: ListedSource, columns: Columns): SourceItem[] =>
  groupUnderParents(tasks.filter((task) => isCited(task, columns))).filter((task) => !isHidden(task, source));

/** The scope's stored tasks in a cited column, in the listing's order, each child right after its parent in its column, without the parents
 * `epics: hide` takes off. */
export const listedTasks = (store: RowsStore, source: ListedSource, columns: Columns): SourceItem[] =>
  inColumns(storedTasks(store, source, columns).tasks, source, columns);

/** A poll's listing, the filter applied, with the tree members it left out (#1213): the stored tasks of a listed task's tree. One archived or
 * deleted in ClickUp has left the store, and so the tree. Under `epics: hide`, none. */
export function listedWithTree(store: RowsStore, source: ListedSource & Pick<ClickupSourceConfig, 'filter'>, columns: Columns, me: string | undefined): { tasks: SourceItem[]; tree: SourceTree } {
  const { stored, links, tasks: all } = storedTasks(store, source, columns);
  const tasks = inColumns(all, source, columns).filter((task) => isListed(task, source, columns, me));
  if (source.epics === 'hide') return { tasks, tree: { members: [], children: {} } };
  return { tasks, tree: clickupMembers({ stored, links, all, listed: tasks }, (task) => isFiltered(task, source, me)) };
}
