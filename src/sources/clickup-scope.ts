import type { ClickupScopePath } from '../types.js';
import { type ClickupScope, scopeKey } from './clickup-queries.js';

// A source's scope as the config writes it (#1247). The parser and the adapter share these, so the config and the store name a scope alike

const levelsOf = ({ space, folders, list }: ClickupScopePath): ClickupScope[] => [
  { kind: 'space', id: space }, ...folders.map((id): ClickupScope => ({ kind: 'folder', id })), ...(list === undefined ? [] : [{ kind: 'list' as const, id: list }]),
];

/** What the source reads: the deepest level of its path. */
export const scopeOf = (path: ClickupScopePath): ClickupScope => levelsOf(path).at(-1) ?? { kind: 'space', id: path.space };

/** Every level from the Space down, as scopeKey writes one. */
export const scopeLevels = (path: ClickupScopePath): string[] => levelsOf(path).map(scopeKey);
