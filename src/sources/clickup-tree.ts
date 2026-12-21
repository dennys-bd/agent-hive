import type { StoredSourceItem } from '../read-model/source-items.js';
import type { SourceConfig, SourceItem, SourceTree, TreeMember } from '../types.js';
import { isDoneType } from './clickup-outside.js';
import { membersOf, type TreeLinks } from './github-tree.js';
import { linksOf } from './jira-tree.js';

// A ClickUp scope's tree (#1258), read from the parent the sync stores through the link builder Jira's uses (jira-tree.ts), so the task tree
// and the "tree started" rule read both alike. ClickUp has no levels to tell apart: every stored pair counts while the subtasks toggle is on,
// at any depth. Lists and Folders are no levels

type Stored = Pick<StoredSourceItem, 'item'>;
type Subtasks = Pick<Extract<SourceConfig, { type: 'clickup' }>, 'subtasks'>;

// The decomposition's rule for a done task, the one blockers read too (#1255)
const isClosed = ({ item }: Stored): boolean => isDoneType(item.data.statusType);

/** Each stored task's tree links over a whole listing, keyed by its ClickUp id. A parent with no row (archived, in another scope) links nothing. */
export const clickupLinks = (listing: readonly Stored[], source: Subtasks): Map<string, TreeLinks> => linksOf(listing, () => source.subtasks, isClosed);

/** What a poll's tree members are read from: the stored rows, their links, every stored task with its tree and the tasks the poll lists. */
export interface TreeListing { stored: readonly Stored[]; links: ReadonlyMap<string, TreeLinks>; all: readonly SourceItem[]; listed: readonly SourceItem[] }

/** The tree members a poll left out (#1213), as Jira's: closed by status type, `filter` when the source's filter rejects one, else `listing`. */
export function clickupMembers({ stored, links, all, listed }: TreeListing, isFiltered: (task: SourceItem) => boolean): SourceTree {
  const closed = new Set(stored.filter(isClosed).map((s) => s.item.nodeId));
  const byId = new Map(all.map((task) => [task.item.itemId, task]));
  const memberOf = (itemId: string): TreeMember | undefined => {
    const task = byId.get(itemId);
    if (task === undefined) return undefined;
    const { id, title, url, epic } = task.item;
    return {
      itemId, id, title, url, closed: closed.has(itemId), reason: isFiltered(task) ? 'filter' : 'listing',
      ...(task.column === '' ? {} : { status: task.column }), ...(epic === undefined ? {} : { epic: true as const }),
    };
  };
  return membersOf(links, new Set(listed.map((task) => task.item.itemId)), memberOf);
}
