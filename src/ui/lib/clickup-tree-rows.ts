// The ClickUp scope picker's rows (#1249). Pure, so node:test checks it.
import { type ClickupScope, scopeLevels, scopeOf } from '../../sources/clickup-scope.js';
import type { ClickupScopeEntry } from '../../types.js';
import type { ClickupTree } from './settings-clickup.js';

export interface TreeRow { entry: ClickupScopeEntry; key: string; level: number; kind: ClickupScope['kind'] }

const rowOf = (entry: ClickupScopeEntry): TreeRow => {
  const levels = scopeLevels(entry.path);
  return { entry, key: levels.at(-1) ?? '', level: levels.length, kind: scopeOf(entry.path).kind };
};
const parentOf = (entry: ClickupScopeEntry): string => scopeLevels(entry.path).at(-2) ?? '';

// ClickUp may answer a subfolder before its parent (#1248): each row is found under its parent by path, siblings in the route's order
function under(parent: string, tree: ClickupTree): TreeRow[] {
  return tree.filter((e) => parentOf(e) === parent).flatMap((e) => { const row = rowOf(e); return [row, ...under(row.key, tree)]; });
}

/** The Spaces in their order, and under each open one its Folders and Lists depth first; `trees` and `open` by Space id. */
export const treeRows = (spaces: ClickupTree, trees: Readonly<Record<string, ClickupTree>>, open: ReadonlySet<string>): TreeRow[] =>
  spaces.flatMap((space) => { const row = rowOf(space); return [row, ...(open.has(space.path.space) ? under(row.key, trees[space.path.space] ?? []) : [])]; });

/** A search's matches: the names holding the text, case ignored. */
export function matchRows(rows: readonly TreeRow[], text: string): TreeRow[] {
  const wanted = text.trim().toLowerCase();
  return rows.filter((r) => r.entry.name.toLowerCase().includes(wanted));
}
