import type { ReadModel } from '../read-model/db.js';
import type { ProjectBuiltins, ProjectItem, ProjectView, ReadOptions } from '../types.js';
import { type ClickupSourceConfig, type Columns, isFiltered, taskOf } from './clickup-listing.js';
import { clickupProjectItem } from './clickup-project-item.js';
import { type ClickupCall, type ClickupScope, scopeKey } from './clickup-queries.js';
import { otherIds, othersOf } from './clickup-relations.js';
import { lostReason, passScope, syncScope } from './clickup-sync.js';
import { lostText } from './clickup-structure.js';
import { clickupLinks } from './clickup-tree.js';
import { viewFields, viewStatuses } from './jira-project.js';
import { isHidden, withTree } from './jira-tree.js';

/** What the view reads (#1254): the read model under the account's rows key, the scope, the source and the name `@me` reads as. */
export interface ClickupProjectContext {
  call: ClickupCall;
  db: Pick<ReadModel, 'items' | 'transaction' | 'scope' | 'setScope'>;
  rows: string;
  team: string;
  scope: ClickupScope;
  source: ClickupSourceConfig;
  columns: Columns;
  me: string | undefined;
}

// ClickUp has no field order to place them in, as Jira: status, labels and assignees come before every field column
const BUILTINS: ProjectBuiltins = { status: 0, labels: 0, assignees: 0 };

/** The native view (#1254), from the read model alone: the store holds the whole scope, so nothing is truncated. fresh runs a round (what
 * changed) and then the full pass (what a round cannot see: a deletion, a dependency, a lost List) before reading. */
export async function clickupProject(ctx: ClickupProjectContext, options: ReadOptions = {}): Promise<ProjectView> {
  const { call, db, rows, team, scope, source, columns, me } = ctx;
  if (options.fresh === true) {
    const deps = { call, db, source: rows, team, scope };
    await syncScope(deps);
    await passScope(deps);
  }
  const key = scopeKey(scope);
  // as listItems: a lost scope is the view's error, never its last stored rows
  const lost = lostReason(db, rows, key);
  if (lost !== undefined) throw new Error(lostText(scope, lost));
  const fields = db.items.fields(rows, key);
  const stored = db.items.items(rows, db.items.listing(rows, key));
  const otherOf = othersOf({ db, source: rows, scope: key }, otherIds(stored.map((s) => s.item.data.dependencies), stored.map((s) => s.item.data.linkedIds)));
  const links = clickupLinks(stored, source);
  // The table nests a row under the row whose shown id its parent names; ClickUp stores the parent by its internal id
  const keyOf = new Map(stored.map((s) => [s.item.nodeId, s.item.key]));
  // The tree is read over the whole listing, as listItems does: epics: hide needs a parent's children to mark it
  const items = stored.map((s): ProjectItem => {
    const entry = withTree(taskOf(s, source, columns, otherOf), links.get(s.item.nodeId), source);
    const out = isFiltered(entry, source, me) ? 'filter' : isHidden(entry, source) ? 'epic' : undefined;
    const parent = s.item.parentId === null ? undefined : keyOf.get(s.item.parentId);
    return { ...clickupProjectItem(s, entry, out), ...(parent === undefined ? {} : { parent }) };
  });
  return { statuses: viewStatuses(fields), fields: viewFields(fields, stored), builtins: BUILTINS, items, truncated: false };
}
