import type { ClickupScopePath } from '../types.js';

// A source's scope as the config writes it (#1247). The parser, the adapter and the settings form share these, so the config, the store and
// the form name a scope alike. A leaf (#1249): it imports types.ts alone, so the UI can import it without the read model.

/** What a source reads: one Space, Folder or List, by ClickUp's id. */
export interface ClickupScope { kind: 'space' | 'folder' | 'list'; id: string }

/** What a ClickUp id looks like: the config parser checks the ids it keeps by it too (#1247). */
export const ID = /^[A-Za-z0-9_-]+$/;

/** The read model's scope of a source: `list:901`. */
export const scopeKey = (scope: ClickupScope): string => `${scope.kind}:${scope.id}`;

const levelsOf = ({ space, folders, list }: ClickupScopePath): ClickupScope[] => [
  { kind: 'space', id: space }, ...folders.map((id): ClickupScope => ({ kind: 'folder', id })), ...(list === undefined ? [] : [{ kind: 'list' as const, id: list }]),
];

/** What the source reads: the deepest level of its path. */
export const scopeOf = (path: ClickupScopePath): ClickupScope => levelsOf(path).at(-1) ?? { kind: 'space', id: path.space };

/** Every level from the Space down, as scopeKey writes one. */
export const scopeLevels = (path: ClickupScopePath): string[] => levelsOf(path).map(scopeKey);

const KINDS: readonly ClickupScope['kind'][] = ['space', 'folder', 'list'];

/** scopeKey read back (#1248): how Settings names a scope in a query, so the text is checked before its id reaches a path. */
export function scopeOfKey(key: string): ClickupScope | undefined {
  const kind = KINDS.find((k) => key.startsWith(`${k}:`));
  if (kind === undefined) return undefined;
  const id = key.slice(kind.length + 1);
  return ID.test(id) ? { kind, id } : undefined;
}

/** A ClickUp source as the nesting check reads it: by a name, so the parser and the form each name their rows their own way (#1249). */
export interface ScopedSource { name: string; team: string; scope: ClickupScopePath }
/** inner's scope lies inside outer's: both would list the same tasks. */
export interface ScopeNesting { inner: string; outer: string }

/** Every nesting of one team (#1247, #1249): the outer's deepest level is looked for anywhere in the inner's path, not as a prefix, since a
 * Folder moved after one of the two was saved leaves their paths different. The same scope twice is no nesting. */
export function nestedScopes(sources: readonly ScopedSource[]): ScopeNesting[] {
  const scopes = sources.map((s) => ({ name: s.name, team: s.team, deepest: scopeKey(scopeOf(s.scope)), levels: scopeLevels(s.scope) }));
  return scopes.flatMap((inner) => scopes
    .filter((outer) => outer.team === inner.team && outer.deepest !== inner.deepest && inner.levels.includes(outer.deepest))
    .map((outer) => ({ inner: inner.name, outer: outer.name })));
}
