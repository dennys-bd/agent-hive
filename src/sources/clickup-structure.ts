import { WireError } from '../read-model/normalize.js';
import type { SourceItem } from '../read-model/source-items.js';
import { ClickupHttpError } from './clickup-fetch.js';
import type { ClickupColumn } from '../types.js';
import { type ClickupCall, type ClickupScope, type ClickupTask, idPart, memberName, recordOf, recordsOf, textOf } from './clickup-queries.js';
import { arrayAt, type Json, recordAt, textAt } from './jira-queries.js';

// What surrounds the tasks (#1246): the Space, Folder or List a source reads, its Lists with their statuses, and the options Settings offers

export type ClickupStatus = ClickupColumn;
export type ClickupStatusType = ClickupStatus['type'];
export interface ClickupEntry { id: string; name: string }
/** statuses is null when the answer carried none: only a Folder's nested Lists carry them (probed 2026-12-20). */
export interface ClickupList extends ClickupEntry { overridesStatuses: boolean; statuses: ClickupStatus[] | null }
/** parentId: the Folder a subfolder is nested in; ClickUp answers them all in one flat list. */
export interface ClickupFolder extends ClickupEntry { parentId: string | null; lists: ClickupList[] }
/** folderName: of a List that is in a Folder, what its tasks' Folder field holds (#1248). */
export interface ClickupScopeRead { state: 'live' | 'deleted' | 'archived'; name: string; spaceId: string; statuses: ClickupStatus[]; folderName?: string }
/** What a Space or a Folder holds: every Folder from it down, and the Lists in none. */
export interface ClickupScopeParts { folders: ClickupFolder[]; folderless: ClickupList[] }
/** A scope's Lists: their ids, and the union of their statuses. */
export interface ClickupScopeLists { listIds: string[]; statuses: ClickupStatus[] }
export interface ClickupFieldDef extends ClickupEntry { type: string; options: string[] | null }
export type ClickupFieldOptions = Pick<ClickupFieldDef, 'name' | 'type' | 'options'>;

const NOT_FOUND = 404;
const OUT_OF_REACH = 'OAUTH_027'; // also the answer for an id that never existed, so it never counts as lost
const CHECKBOX = ['true', 'false']; // the texts the sync stores
const TYPES: readonly ClickupStatusType[] = ['open', 'custom', 'done', 'closed']; // a task's path through them, and the columns' order
const byType = (a: ClickupStatus, b: ClickupStatus): number => TYPES.indexOf(a.type) - TYPES.indexOf(b.type);

// ClickUp answers a Folder's statuses out of order (probed), and documents orderindex as the place within a type
function statusesOf(value: unknown, what: string): ClickupStatus[] {
  return arrayAt(value, what).map(recordOf).flatMap((s) => {
    const name = textOf(s?.status);
    const type = TYPES.find((t) => t === s?.type) ?? 'custom';
    return name === undefined ? [] : [{ name, type, at: typeof s?.orderindex === 'number' ? s.orderindex : 0 }];
  }).sort((a, b) => byType(a, b) || a.at - b.at).map(({ name, type }) => ({ name, type }));
}

const entryOf = (json: Json, what: string): ClickupEntry => ({ id: textAt(json, 'id', what), name: textAt(json, 'name', what) });

function listOf(value: unknown): ClickupList {
  const json = recordAt(value, 'clickup list');
  const hasStatuses = Array.isArray(json.statuses) && json.statuses.length > 0;
  // only a plain false says the List inherits: anything else is read by itself, which is always right
  return { ...entryOf(json, 'clickup list'), overridesStatuses: json.override_statuses !== false, statuses: hasStatuses ? statusesOf(json.statuses, 'clickup list statuses') : null };
}

// A folderless List answers a placeholder Folder named "hidden"
function folderNameOf(list: Json): string | undefined {
  const folder = recordOf(list.folder);
  return folder?.hidden === true ? undefined : textOf(folder?.name);
}

/** The scope itself, read before its tasks are: a lost scope's listing looks like an empty one (findings §1). A deleted List or Folder answers
 * `deleted`, a deleted Space a 404. Out of reach (OAUTH_027) is the caller's: an id that never existed answers the same. */
export async function readScope(call: ClickupCall, scope: ClickupScope): Promise<ClickupScopeRead> {
  let json: Json;
  try {
    json = recordAt(await call(`/v2/${scope.kind}/${idPart(scope.id)}`), 'clickup scope');
  } catch (err) {
    if (err instanceof ClickupHttpError && err.status === NOT_FOUND) return { state: 'deleted', name: '', spaceId: '', statuses: [] };
    throw err;
  }
  const folderName = scope.kind === 'list' ? folderNameOf(json) : undefined;
  return {
    state: json.deleted === true ? 'deleted' : json.archived === true ? 'archived' : 'live',
    name: textAt(json, 'name', 'clickup scope'),
    spaceId: scope.kind === 'space' ? scope.id : textAt(recordAt(json.space, 'clickup scope space'), 'id', 'clickup scope space'),
    statuses: statusesOf(json.statuses, 'clickup scope statuses'),
    ...(folderName === undefined ? {} : { folderName }),
  };
}

export const scopeName = ({ kind, id }: ClickupScope): string => `ClickUp ${kind} ${id}`;
export const lostText = (scope: ClickupScope, reason: Exclude<ClickupScopeRead['state'], 'live'>): string => `${scopeName(scope)} is ${reason}`;

/** readScope for whoever tells the user why a scope cannot be read (#1247): ClickUp's code becomes the Hive's words. */
export async function readOwnScope(call: ClickupCall, scope: ClickupScope): Promise<ClickupScopeRead> {
  try {
    return await readScope(call, scope);
  } catch (err) {
    if (err instanceof ClickupHttpError && err.ecode === OUT_OF_REACH) {
      throw new Error(`${scopeName(scope)} cannot be reached: it does not exist, or the connected user has no access to it`);
    }
    throw err;
  }
}

/** The scope when it can offer anything: a lost one has no columns and no options, so it rejects naming itself. */
export async function readLiveScope(call: ClickupCall, scope: ClickupScope): Promise<ClickupScopeRead> {
  const read = await readOwnScope(call, scope);
  if (read.state !== 'live') throw new Error(lostText(scope, read.state));
  return read;
}

/** One List's effective statuses, in order: what a close, the fields panel and a create dialog read live. */
export async function readListStatuses(call: ClickupCall, listId: string): Promise<ClickupStatus[]> {
  return statusesOf(recordAt(await call(`/v2/list/${idPart(listId)}`), 'clickup list').statuses, 'clickup list statuses');
}

export async function readSpaces(call: ClickupCall, team: string): Promise<ClickupEntry[]> {
  const json = recordAt(await call(`/v2/team/${idPart(team)}/space`), 'clickup spaces');
  return arrayAt(json.spaces, 'clickup spaces').map((s) => entryOf(recordAt(s, 'clickup space'), 'clickup space'));
}

export async function readFolders(call: ClickupCall, spaceId: string): Promise<ClickupFolder[]> {
  const json = recordAt(await call(`/v2/space/${idPart(spaceId)}/folder`), 'clickup folders');
  return arrayAt(json.folders, 'clickup folders').map((value) => {
    const folder = recordAt(value, 'clickup folder');
    return { ...entryOf(folder, 'clickup folder'), parentId: textOf(folder.parent_folder) ?? null, lists: arrayAt(folder.lists, 'clickup folder lists').map(listOf) };
  });
}

export async function readFolderlessLists(call: ClickupCall, spaceId: string): Promise<ClickupList[]> {
  const json = recordAt(await call(`/v2/space/${idPart(spaceId)}/list`), 'clickup lists');
  return arrayAt(json.lists, 'clickup lists').map(listOf);
}

// A Folder's filter answers its subfolders' tasks too (probed), so its columns come from them all. Bounded, should two name each other
function under(folders: readonly ClickupFolder[], rootId: string): ClickupFolder[] {
  const parents = new Map(folders.map((f) => [f.id, f.parentId]));
  return folders.filter((folder) => {
    let at: string | null = folder.id;
    for (let depth = 0; at !== null && depth <= folders.length; depth++) {
      if (at === rootId) return true;
      at = parents.get(at) ?? null;
    }
    return false;
  });
}

// Ids differ per List, and a move matches a name without regard to case (findings §3): one column per name, the first List's
function unionOf(lists: readonly ClickupStatus[][]): ClickupStatus[] {
  const byName = new Map<string, ClickupStatus>();
  for (const status of lists.flat()) if (!byName.has(status.name.toLowerCase())) byName.set(status.name.toLowerCase(), status);
  return [...byName.values()].sort(byType);
}

/** A scope's Folders and Lists by name, with no status read (#1248). A List holds neither. */
export async function readScopeParts(call: ClickupCall, scope: ClickupScope, spaceId: string): Promise<ClickupScopeParts> {
  if (scope.kind === 'list') return { folders: [], folderless: [] };
  const folders = await readFolders(call, spaceId);
  if (scope.kind === 'folder') return { folders: under(folders, scope.id), folderless: [] };
  return { folders, folderless: await readFolderlessLists(call, spaceId) };
}

/** The Lists of a scope, Folders' first, with the union of their statuses. `read` is readScope's answer, whose statuses a folderless List
 * inherits. A List costs a request of its own only when the answer that lists it leaves its statuses out and it does not inherit the Space's. */
export async function readScopeLists(call: ClickupCall, scope: ClickupScope, read: ClickupScopeRead): Promise<ClickupScopeLists> {
  if (scope.kind === 'list') return { listIds: [scope.id], statuses: unionOf([read.statuses]) };
  const { folders, folderless } = await readScopeParts(call, scope, read.spaceId);
  const nested = folders.flatMap((f) => f.lists);
  const statuses: ClickupStatus[][] = [];
  for (const list of nested) statuses.push(list.statuses ?? await readListStatuses(call, list.id));
  for (const list of folderless) statuses.push(list.statuses ?? (list.overridesStatuses ? await readListStatuses(call, list.id) : read.statuses));
  return { listIds: [...nested, ...folderless].map((list) => list.id), statuses: unionOf(statuses) };
}

export const readScopeStatuses = async (call: ClickupCall, scope: ClickupScope, read: ClickupScopeRead): Promise<ClickupStatus[]> =>
  (await readScopeLists(call, scope, read)).statuses;

/** Whether a task, as clickup-item.ts maps it, lives in the scope (#1247), by its home List. A Folder's scope includes its subfolders, so a
 * task of another Folder costs one read of its Space's. One with no Folder is in none. */
export async function isInScope(call: ClickupCall, scope: ClickupScope, { listId, folderId, spaceId }: SourceItem['data']): Promise<boolean> {
  if (scope.kind === 'list') return listId === scope.id;
  if (scope.kind === 'space') return spaceId === scope.id;
  if (folderId === scope.id) return true;
  if (typeof folderId !== 'string' || typeof spaceId !== 'string') return false;
  return under(await readFolders(call, spaceId), scope.id).some((folder) => folder.id === folderId);
}

/** The team's members by the name a task's assignees are stored under. There is no read of one team: GET /team answers them all. */
export async function readMembers(call: ClickupCall, team: string): Promise<ClickupEntry[]> {
  const found = recordsOf(recordAt(await call('/v2/team'), 'clickup teams').teams).find((t) => t.id === team);
  if (found === undefined) throw new WireError('clickup team');
  return recordsOf(found.members).flatMap((member) => {
    const user = recordOf(member.user);
    const name = memberName(user);
    return name === undefined || (typeof user?.id !== 'number' && typeof user?.id !== 'string') ? [] : [{ id: String(user.id), name }];
  });
}

export async function readTags(call: ClickupCall, spaceId: string): Promise<string[]> {
  const json = recordAt(await call(`/v2/space/${idPart(spaceId)}/tag`), 'clickup tags');
  return arrayAt(json.tags, 'clickup tags').map((t) => textAt(recordAt(t, 'clickup tag'), 'name', 'clickup tag'));
}

// A drop-down names its options by name, a labels field by label; a checkbox has the two the sync stores
function optionsOf(field: Json): string[] | null {
  if (field.type === 'checkbox') return [...CHECKBOX];
  if (field.type !== 'drop_down' && field.type !== 'labels') return null;
  const key = field.type === 'labels' ? 'label' : 'name';
  return recordsOf(recordOf(field.type_config)?.options).flatMap((o) => textOf(o[key]) ?? []);
}

/** The custom fields a List's tasks can have: its own, its Folder's, its Space's and the team's. */
export async function readListFields(call: ClickupCall, listId: string): Promise<ClickupFieldDef[]> {
  const json = recordAt(await call(`/v2/list/${idPart(listId)}/field`), 'clickup fields');
  return arrayAt(json.fields, 'clickup fields').map((value) => {
    const field = recordAt(value, 'clickup field');
    return { ...entryOf(field, 'clickup field'), type: textAt(field, 'type', 'clickup field'), options: optionsOf(field) };
  });
}

/** The custom fields a task carries, set or not (#1248). One of the wrong shape is skipped, as the sync skips it. */
export function fieldsOfTask(task: ClickupTask): ClickupFieldOptions[] {
  return recordsOf(task.custom_fields).flatMap((field) => {
    const [name, type] = [textOf(field.name), textOf(field.type)];
    return name === undefined || type === undefined ? [] : [{ name, type, options: optionsOf(field) }];
  });
}
