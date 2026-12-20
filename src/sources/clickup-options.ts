import type { ClickupColumn, ClickupScopeEntry, FilterOptions } from '../types.js';
import { storedKindOf } from './clickup-item.js';
import { type ClickupCall, type ClickupScope, listTasks } from './clickup-queries.js';
import {
  type ClickupFieldOptions, type ClickupScopeParts, type ClickupScopeRead, fieldsOfTask, readListFields, readLiveScope, readMembers, readScopeParts, readScopeStatuses,
  readSpaces, readTags,
} from './clickup-structure.js';

// What Settings offers for a ClickUp source before it is saved (#1248), read live: an unsaved source has no rows in the read model

// Only a List's own read answers the fields created on it, so a complete read costs a request per List, out of the 100 a minute the token
// shares with the sync. Past this many the recent tasks are sampled instead, and the answer says so
const MAX_LISTS_READ = 30;
const MAX_TASK_PAGES = 10;
const PRIORITIES = ['urgent', 'high', 'normal', 'low']; // ClickUp's own, the same in every team

const unique = (values: readonly string[]): string[] => [...new Set(values)];

/** The team's Spaces: the picker's first level. */
export async function spaceEntries(call: ClickupCall, team: string): Promise<ClickupScopeEntry[]> {
  return (await readSpaces(call, team)).map(({ id, name }) => ({ name, path: { space: id, folders: [] } }));
}

// From the top Folder down. It stops at a parent the answer lacks and at one already passed, so no Folder is dropped and none hangs the walk
function chainOf(parents: ReadonlyMap<string, string | null>, id: string): string[] {
  let chain: string[] = [];
  for (let at: string | null = id; at !== null && parents.has(at) && !chain.includes(at); at = parents.get(at) ?? null) chain = [at, ...chain];
  return chain;
}

/** A Space's Folders, each followed by its Lists, then the folderless Lists. ClickUp may answer a subfolder before its parent: the path tells. */
export async function treeEntries(call: ClickupCall, space: string): Promise<ClickupScopeEntry[]> {
  const { folders, folderless } = await readScopeParts(call, { kind: 'space', id: space }, space);
  const parents = new Map(folders.map((f) => [f.id, f.parentId]));
  const nested = folders.flatMap((folder): ClickupScopeEntry[] => {
    const path = { space, folders: chainOf(parents, folder.id) };
    return [{ name: folder.name, path }, ...folder.lists.map(({ id, name }) => ({ name, path: { ...path, list: id } }))];
  });
  return [...nested, ...folderless.map(({ id, name }) => ({ name, path: { space, folders: [], list: id } }))];
}

/** The scope's columns, each with its type. */
export async function scopeColumns(call: ClickupCall, scope: ClickupScope): Promise<ClickupColumn[]> {
  return readScopeStatuses(call, scope, await readLiveScope(call, scope));
}

interface Named { lists: { id: string; name: string }[]; folders: string[] }
function namedOf(scope: ClickupScope, read: ClickupScopeRead, { folders, folderless }: ClickupScopeParts): Named {
  if (scope.kind === 'list') return { lists: [{ id: scope.id, name: read.name }], folders: read.folderName === undefined ? [] : [read.folderName] };
  return { lists: [...folders.flatMap((f) => f.lists), ...folderless], folders: folders.map((f) => f.name) };
}

// One entry per name, as the facets hold one value per name, with the options of every List that has the field
function joinedFields(fields: readonly ClickupFieldOptions[]): FilterOptions['projectFields'] {
  const stored = fields.filter((f) => storedKindOf(f) !== undefined);
  return unique(stored.map((f) => f.name)).map((name) => ({ name, options: unique(stored.filter((f) => f.name === name).flatMap((f) => f.options ?? [])) }));
}

/** Everything a filter or a task property rule of the scope can read. At most 35 requests, whatever its size. */
export async function scopeFilterOptions(call: ClickupCall, team: string, scope: ClickupScope): Promise<FilterOptions> {
  const read = await readLiveScope(call, scope);
  const [members, tags, parts] = await Promise.all([readMembers(call, team), readTags(call, read.spaceId), readScopeParts(call, scope, read.spaceId)]);
  const { lists, folders } = namedOf(scope, read, parts);
  const isComplete = lists.length <= MAX_LISTS_READ;
  const fields: ClickupFieldOptions[] = isComplete
    ? (await Promise.all(lists.map(({ id }) => readListFields(call, id)))).flat()
    : (await listTasks(call, team, scope, { orderBy: 'updated', maxPages: MAX_TASK_PAGES })).flat().flatMap(fieldsOfTask);
  return {
    assignees: unique(['@me', ...members.map((m) => m.name)]), labels: unique(tags), milestones: [], repositories: [],
    projectFields: [
      { name: 'List', options: unique(lists.map((l) => l.name)) }, { name: 'Folder', options: unique(folders) }, { name: 'Priority', options: [...PRIORITIES] },
      ...joinedFields(fields),
    ],
    ...(isComplete ? {} : { fieldsIncomplete: true as const }),
  };
}
