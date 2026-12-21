// A ClickUp source's draft and its pure edges (#1247, #1249), out of settings-form.ts, which is near 400 lines. Pure, so node:test checks it.
import { nestedScopes, scopeKey, scopeLevels, scopeOf } from '../../sources/clickup-scope.js';
import type { ClickupColumn, ClickupScopeEntry, ClickupScopePath, ClickupSourceFields } from '../../types.js';
import { t } from '../i18n.js';
import type { SourceDraft } from './settings-form.js';

export type ClickupDraft = Pick<ClickupSourceFields, 'team' | 'scope' | 'createList' | 'subtasks'>;
/** A Space's tree as /settings/clickup/tree answers it, or a team's Spaces as /settings/clickup/spaces does. */
export type ClickupTree = readonly ClickupScopeEntry[];
/** A ClickUp row with a scope, for the nesting check. */
export interface ScopedRow { id: string; name: string; team: string; scope: ClickupScopePath }
/** Why a scope is refused: inside names the first outer source only, as the parser does; contains names every source it holds. */
export interface ScopeRefusal { relation: 'inside' | 'contains'; paths: string[]; sources: string[] }

// Nothing picked, subtasks on: a new source's default (#1249); only ever spread, never edited in place
export const EMPTY_CLICKUP: ClickupDraft = { team: '', scope: { space: '', folders: [] }, createList: '', subtasks: true };
/** The dialog's row in the nesting check: a saved row's id is a UUID, never empty. */
export const NEW_SCOPE_ROW = '';

export const clickupDraft = ({ team, scope, createList, subtasks }: ClickupSourceFields): ClickupDraft => ({ team, scope, createList, subtasks });

/** Whether the row names a team and a scope: what every scope-keyed read needs. */
export const isClickupChosen = ({ team, scope }: Pick<ClickupDraft, 'team' | 'scope'>): boolean => team !== '' && scope.space !== '';
export const isClickupComplete = (c: ClickupDraft): boolean => isClickupChosen(c) && c.createList !== '';
/** A scope's one key, its deepest level, as the read model and the routes name it: `folder:801`. */
export const scopeKeyOf = (scope: ClickupScopePath): string => scopeKey(scopeOf(scope));
/** A Space's tree in the store, by team: the key says whose it is. */
export const treeKey = (team: string, space: string): string => `${team}:${space}`;

const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();
const scoped = ({ team, scope }: Pick<ClickupDraft, 'team' | 'scope'>): string => query({ type: 'clickup', team, scope: scopeKeyOf(scope) });
export const clickupColumnsUrl = (c: Pick<ClickupDraft, 'team' | 'scope'>): string => `/settings/source-columns?${scoped(c)}`;
export const clickupFilterOptionsUrl = (c: Pick<ClickupDraft, 'team' | 'scope'>): string => `/settings/filter-options?${scoped(c)}`;
export const clickupSpacesUrl = (team: string): string => `/settings/clickup/spaces?${query({ team })}`;
export const clickupTreeUrl = (team: string, space: string): string => `/settings/clickup/tree?${query({ team, space })}`;

const startsWith = (levels: readonly string[], prefix: readonly string[]): boolean => prefix.every((level, i) => levels[i] === level);

/** The scope's Lists in the tree's order: itself for a List, every List under a Space or a Folder, nested Folders included. */
export function listsUnder(tree: ClickupTree, scope: ClickupScopePath): string[] {
  if (scope.list !== undefined) return [scope.list];
  const levels = scopeLevels(scope);
  return tree.flatMap((e) => (e.path.list !== undefined && startsWith(scopeLevels(e.path), levels) ? [e.path.list] : []));
}

/** A picked scope: a List is where new tasks go; a Space or a Folder presets its first List, '' while its tree is unread or it has none. */
export const withScope = (draft: ClickupDraft, entry: ClickupScopeEntry, tree: ClickupTree): ClickupDraft =>
  ({ ...draft, scope: entry.path, createList: listsUnder(tree, entry.path)[0] ?? '' });

/** The scope's names from the Space down, joined by " / "; a level whose name was not read yet shows its id. */
export function scopePath(scope: ClickupScopePath, spaces: ClickupTree, tree: ClickupTree): string {
  const named = new Map([...spaces, ...tree].map((e) => [scopeKeyOf(e.path), e.name]));
  return scopeLevels(scope).map((key) => named.get(key) ?? key.slice(key.indexOf(':') + 1)).join(' / ');
}

/** The message refusing a ClickUp row with an empty required key, naming it; undefined when the parser will take every key. */
export function clickupProblem(source: string, c: ClickupDraft): string | undefined {
  if (c.team === '') return t('settings.error.clickup.team', { source });
  if (c.scope.space === '') return t('settings.error.clickup.scope', { source });
  return c.createList === '' ? t('settings.error.clickup.createList', { source }) : undefined;
}

type Row = Pick<SourceDraft, 'id' | 'name' | 'type' | 'clickup'>;
/** The ClickUp rows that name a scope: what the nesting check compares. */
export const scopedRows = (rows: readonly Row[]): ScopedRow[] =>
  rows.flatMap((r) => (r.type === 'clickup' && isClickupChosen(r.clickup) ? [{ id: r.id, name: r.name.trim(), team: r.clickup.team, scope: r.clickup.scope }] : []));

/** The other sources a row's scope lies inside or holds, by the parser's own rule (nestedScopes). The row itself, by id, is left out, so the
 * detail never refuses a row against its own saved scope. */
export function scopeRefusal(row: ScopedRow, rows: readonly ScopedRow[], spaces: Readonly<Record<string, ClickupTree>>, trees: Readonly<Record<string, ClickupTree>>): ScopeRefusal | undefined {
  const others = rows.filter((r) => r.id !== row.id);
  const pairs = nestedScopes([row, ...others].map((r) => ({ name: r.id, team: r.team, scope: r.scope })));
  const named = (relation: ScopeRefusal['relation'], ids: readonly string[]): ScopeRefusal => {
    const hit = others.filter((r) => ids.includes(r.id));
    return { relation, paths: hit.map((r) => scopePath(r.scope, spaces[r.team] ?? [], trees[treeKey(r.team, r.scope.space)] ?? [])), sources: hit.map((r) => r.name) };
  };
  const outer = pairs.find((p) => p.inner === row.id);
  if (outer !== undefined) return named('inside', [outer.outer]);
  const inners = pairs.filter((p) => p.outer === row.id).map((p) => p.inner);
  return inners.length === 0 ? undefined : named('contains', inners);
}

export function refusalText({ relation, paths, sources }: ScopeRefusal): string {
  const join = (items: readonly string[]): string => items.join(t('settings.source.clickup.and'));
  if (relation === 'inside') return t('settings.source.clickup.inside', { path: paths[0] ?? '', source: sources[0] ?? '' });
  return t(sources.length === 1 ? 'settings.source.clickup.contains' : 'settings.source.clickup.containsMany', { path: join(paths), source: join(sources) });
}

/** The save's refusal of two ClickUp rows whose scopes nest, naming both as the parser does; undefined when none do. */
export function nestedProblem(rows: readonly Row[]): string | undefined {
  const first = nestedScopes(scopedRows(rows))[0];
  return first === undefined ? undefined : t('settings.error.clickup.nested', { source: first.inner, outer: first.outer });
}

/** The picker's "· source <name>" tags: each other row's scope, by scopeKeyOf. */
export const takenScopes = (rows: readonly ScopedRow[], except: string): Record<string, string> =>
  Object.fromEntries(rows.filter((r) => r.id !== except).map((r) => [scopeKeyOf(r.scope), r.name]));

const isColumn = (value: unknown): value is ClickupColumn =>
  typeof value === 'object' && value !== null && typeof (value as ClickupColumn).name === 'string' && typeof (value as ClickupColumn).type === 'string';
/** A ClickUp scope's columns answer typed statuses (#1248), the other types names alone. */
export const isClickupColumns = (value: unknown): value is ClickupColumn[] => Array.isArray(value) && value.every(isColumn);
/** The names a stage picks from, whichever shape the columns route answered. */
export const columnNames = (listed: unknown): string[] =>
  (Array.isArray(listed) ? listed.flatMap((c: unknown) => (typeof c === 'string' ? [c] : isColumn(c) ? [c.name] : [])) : []);

/** A ClickUp row's summary title: its ClickUp workspace and scope path once the Spaces are read (the workspace alone before a scope is picked);
 * undefined before, so the summary shows the team id. */
export const clickupSummary = (c: ClickupDraft, teamName: string | undefined, spaces: ClickupTree, tree: ClickupTree): string | undefined => {
  if (spaces.length === 0) return undefined;
  const team = teamName ?? c.team;
  return isClickupChosen(c) ? `${team} · ${scopePath(c.scope, spaces, tree)}` : team;
};
