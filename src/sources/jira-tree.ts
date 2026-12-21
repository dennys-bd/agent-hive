import type { StoredSourceItem } from '../read-model/source-items.js';
import type { JiraTree, SourceConfig, SourceItem } from '../types.js';
import { treeFields, type TreeLinks } from './github-tree.js';

// A Jira project's tree (#830), read from the parent the sync stores: the same links GitHub's sub-issues give (github-tree.ts), so the task tree
// and the "tree started" rule read both alike. Only two of Jira's levels count, each behind its own toggle; Advanced Roadmaps levels above the
// epic never do

type Stored = Pick<StoredSourceItem, 'item'>;
// The epics keys both members carry alike (#1258): a ClickUp source passes its config as it is
type Epics = Pick<Extract<SourceConfig, { type: 'jira' | 'clickup' }>, 'epics' | 'epicFollows' | 'switchAt'>;
/** Whether a stored pair is a parent and its child in a source's tree. */
export type Counts = (parent: Stored, child: Stored) => boolean;
/** Whether a stored child counts as closed in its parent's closedChildren. */
export type IsClosed = (child: Stored) => boolean;

const EPIC_LEVEL = 1;
const STANDARD_LEVEL = 0;
const SUBTASK_LEVEL = -1;
export const DONE = 'done'; // the status category key Jira gives every done status, whatever its name

const levelOf = ({ item }: Stored): unknown => item.data.hierarchyLevel;

// Epic to standard issue needs the epic toggle, standard issue to subtask the subtask one. Any other pair is a level the Hive does not read,
// which also caps a tree at three levels whatever the wire claims, so no chain or cycle of epics can grow it
function counts(tree: JiraTree, parent: Stored, child: Stored): boolean {
  const [above, below] = [levelOf(parent), levelOf(child)];
  if (above === EPIC_LEVEL && below === STANDARD_LEVEL) return tree.epics;
  return above === STANDARD_LEVEL && below === SUBTASK_LEVEL && tree.subtasks;
}

/** Each stored task's tree links over a whole listing, keyed by node id, read before a status or a filter drops one: a child filtered out is
 * still a child. A parent outside the listing (another scope, never synced, archived) links nothing, so its child is a root. Which pairs count
 * and which child is closed are the source's (#1258); the rest is the same for every source that stores a parent. Children keep listing order. */
export function linksOf(listing: readonly Stored[], counts: Counts, isClosed: IsClosed): Map<string, TreeLinks> {
  const byId = new Map(listing.map((s) => [s.item.nodeId, s]));
  const parentOf = (child: Stored): string | undefined => {
    const parent = child.item.parentId === null ? undefined : byId.get(child.item.parentId);
    return parent !== undefined && parent !== child && counts(parent, child) ? parent.item.nodeId : undefined;
  };
  const parents = new Map(listing.flatMap((s): [string, string][] => {
    const parent = parentOf(s);
    return parent === undefined ? [] : [[s.item.nodeId, parent]];
  }));
  // built once here and pushed into in place, being this function's own: a large epic costs one pass, never a copy per child
  const under = new Map<string, Stored[]>();
  for (const s of listing) {
    const parent = parents.get(s.item.nodeId);
    if (parent === undefined) continue;
    const kids = under.get(parent);
    if (kids === undefined) under.set(parent, [s]);
    else kids.push(s);
  }
  return new Map(listing.map((s): [string, TreeLinks] => {
    const kids = under.get(s.item.nodeId) ?? [];
    const parent = parents.get(s.item.nodeId);
    const links = { children: kids.map((k) => k.item.nodeId), closedChildren: kids.filter(isClosed).map((k) => k.item.nodeId) };
    return [s.item.nodeId, parent === undefined ? links : { parent, ...links }];
  }));
}

/** A Jira project's links: its two levels, each behind its toggle, and a child closed by its status category. */
export const treeLinks = (listing: readonly Stored[], tree: JiraTree): Map<string, TreeLinks> =>
  linksOf(listing, (parent, child) => counts(tree, parent, child), ({ item }) => item.data.statusCategory === DONE);

/** A task with its links; under `epics: show` a task with children is an epic, at any level, as on GitHub. A Jira or ClickUp epic's
 * activity is never deleted: neither source has an epicDeleteActivity. */
export function withTree(task: SourceItem, links: TreeLinks | undefined, source: Epics): SourceItem {
  if (links === undefined) return task;
  const epic = source.epics === 'show' && links.children.length > 0 ? { epic: { follows: source.epicFollows, switchAt: source.switchAt, deleteActivity: false } } : {};
  return { ...task, item: { ...task.item, ...treeFields(links), ...epic } };
}

/** Whether `epics: hide` takes the task off the source: any task with children, which stay tasks. */
export const isHidden = (task: SourceItem, source: Pick<Epics, 'epics'>): boolean => source.epics === 'hide' && (task.item.children ?? []).length > 0;

/** The tasks with each parent's children right after it, depth first, as GitHub's groupUnderEpics: only a child in its parent's column follows it.
 * The rest keep their order; a cycle leaves its tasks rootless, so they come last, each once. */
export function groupUnderParents(tasks: readonly SourceItem[]): SourceItem[] {
  const byId = new Map(tasks.map((t) => [t.item.itemId, t]));
  const parentOf = (task: SourceItem): SourceItem | undefined => {
    const parent = task.item.parent === undefined ? undefined : byId.get(task.item.parent);
    return parent !== undefined && parent !== task && parent.column === task.column ? parent : undefined;
  };
  const placed = new Set<SourceItem>();
  const walk = (task: SourceItem): SourceItem[] => {
    if (placed.has(task)) return [];
    placed.add(task);
    const children = (task.item.children ?? []).flatMap((id) => {
      const child = byId.get(id);
      return child !== undefined && parentOf(child) === task ? [child] : [];
    });
    return [task, ...children.flatMap(walk)];
  };
  return [...tasks.filter((t) => parentOf(t) === undefined), ...tasks].flatMap(walk);
}

/** The listing with one re-read issue in its place, appended when it lacked it, so a single read's links equal the next listing's. */
export const inPlace = <T extends Stored>(listing: readonly T[], one: T): T[] =>
  listing.some((s) => s.item.nodeId === one.item.nodeId) ? listing.map((s) => (s.item.nodeId === one.item.nodeId ? one : s)) : [...listing, one];
