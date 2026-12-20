import type { SourceItems, StoredSourceItem } from '../read-model/source-items.js';
import { matchesRules } from '../task-filter.js';
import type { Item, SourceConfig, SourceItem, SourceTree, TreeMember } from '../types.js';
import { membersOf, type TreeLinks } from './github-tree.js';
import { facetsOf, type StoredRow, textOf, textsOf, withTaskProps } from './item-listing.js';
import { relationsOf } from './jira-links.js';
import { blockersOf, type CategoryOf, linkedIds, openBlockers, storedCategories, storedLinks } from './jira-relations.js';
import type { JiraIssue } from './jira-queries.js';
import { DONE, groupUnderParents, isHidden, treeLinks, withTree } from './jira-tree.js';

export { issueReader } from './item-listing.js';

export type JiraSourceConfig = Extract<SourceConfig, { type: 'jira' }>;
type Listed = Pick<JiraSourceConfig, 'site' | 'taskProps' | 'blockingLinkTypes'>;

/** A stored issue as the Hive's task, its status the column. Its tree is jira-tree.ts's, read over the whole listing (#830). Its blockers on
 * every task (#828) and its relations (#829), empty lists included, so the sections show; blockedBy only when one is open, as GitHub's. */
export function taskOf(stored: StoredRow, source: Listed, categoryOf: CategoryOf): SourceItem {
  const { item: row } = stored;
  const createdAt = textOf(row.data.createdAt);
  const links = storedLinks(row.data.links);
  const blockers = blockersOf(links, source.blockingLinkTypes, categoryOf);
  const relations = relationsOf(links, source.blockingLinkTypes, categoryOf);
  const blockedBy = openBlockers(blockers);
  const item: Item = {
    itemId: row.nodeId, id: row.key, title: textOf(row.data.title), body: textOf(row.data.body),
    url: `https://${source.site}/browse/${row.key}`, facets: facetsOf(stored), ...(createdAt === '' ? {} : { createdAt }), blockers, relations,
    ...(blockedBy.length > 0 ? { blockedBy } : {}),
  };
  return { item: withTaskProps(item, stored, source.taskProps), column: textOf(row.data.status) };
}

/** The source's filter drops the task (#826): a project row's `out`. An uncited column is not out; the UI knows it from the stages. */
export const isFiltered = (task: SourceItem, source: Pick<JiraSourceConfig, 'filter'>, me: string | undefined): boolean => !matchesRules(source.filter, task.item, me);

/** Whether listItems lists a task: its status a cited column and the source's filter passed, `@me` read as the stored name. */
export const isListed = (task: SourceItem, source: Pick<JiraSourceConfig, 'filter'>, columns: ReadonlySet<string>, me: string | undefined): boolean =>
  columns.has(task.column) && !isFiltered(task, source, me);

/** The project key a read issue answers, from its project field; undefined when Jira answered none. */
export function projectOf(issue: JiraIssue): string | undefined {
  const project = issue.fields.project;
  if (typeof project !== 'object' || project === null || Array.isArray(project)) return undefined;
  const { key } = project as Record<string, unknown>;
  return typeof key === 'string' ? key : undefined;
}

/** What a listing reads of the source: its mapping, its project, its tree toggles and its epics keys. */
export type ListedSource = Listed & Pick<JiraSourceConfig, 'project' | 'tree' | 'epics' | 'epicFollows' | 'switchAt'>;

// Every stored issue of the scope as its task with its tree (#830), the links read over all of them, before a status drops one. The linked
// issues' categories come from one store read for the whole listing, not one per link (#828)
function storedTasks(items: Pick<SourceItems, 'listing' | 'items'>, rows: string, source: ListedSource): { stored: StoredSourceItem[]; links: Map<string, TreeLinks>; tasks: SourceItem[] } {
  const stored = items.items(rows, items.listing(rows, source.project));
  const links = treeLinks(stored, source.tree);
  const categoryOf = storedCategories(items, rows, linkedIds(stored));
  return { stored, links, tasks: stored.map((s) => withTree(taskOf(s, source, categoryOf), links.get(s.item.nodeId), source)) };
}

const inColumns = (tasks: SourceItem[], source: ListedSource, columns: ReadonlySet<string>): SourceItem[] =>
  groupUnderParents(tasks.filter((task) => columns.has(task.column))).filter((task) => !isHidden(task, source));

/** The scope's listing in its stored order, each issue kept when its status is a cited column and it is no parent `epics: hide` takes off;
 * children follow their parent. */
export const listedTasks = (items: Pick<SourceItems, 'listing' | 'items'>, rows: string, source: ListedSource, columns: ReadonlySet<string>): SourceItem[] =>
  inColumns(storedTasks(items, rows, source).tasks, source, columns);

/** A poll's listing, the filter applied, with the tree members it left out (#1213): the stored issues of a listed task's tree, done by their
 * status category. No read of Jira's: one archived or deleted there has left the store, and so the tree. Under `epics: hide`, none. */
export function listedWithTree(items: Pick<SourceItems, 'listing' | 'items'>, rows: string, source: ListedSource & Pick<JiraSourceConfig, 'filter'>, columns: ReadonlySet<string>, me: string | undefined): { tasks: SourceItem[]; tree: SourceTree } {
  const { stored, links, tasks: all } = storedTasks(items, rows, source);
  const tasks = inColumns(all, source, columns).filter((task) => isListed(task, source, columns, me));
  if (source.epics === 'hide') return { tasks, tree: { members: [], children: {} } };
  const done = new Set(stored.filter((s) => s.item.data.statusCategory === DONE).map((s) => s.item.nodeId));
  const byId = new Map(all.map((task) => [task.item.itemId, task]));
  const memberOf = (itemId: string): TreeMember | undefined => {
    const task = byId.get(itemId);
    if (task === undefined) return undefined;
    const { id, title, url, epic } = task.item;
    return {
      itemId, id, title, url, closed: done.has(itemId), reason: isFiltered(task, source, me) ? 'filter' : 'listing',
      ...(task.column === '' ? {} : { status: task.column }), ...(epic === undefined ? {} : { epic: true as const }),
    };
  };
  return { tasks, tree: membersOf(links, new Set(tasks.map((task) => task.item.itemId)), memberOf) };
}

/** The labels on the source's stored issues, once each and sorted (#826): Jira has no per-project list, and these are what the user picks from. */
export function storedLabels(items: Pick<SourceItems, 'listing' | 'items'>, rows: string, project: string): string[] {
  return [...new Set(items.items(rows, items.listing(rows, project)).flatMap((s) => textsOf(s.item.data.labels)))].sort();
}
