import type { ReadModel } from '../read-model/db.js';
import { WireError } from '../read-model/normalize.js';
import type { SourceItem } from '../read-model/source-items.js';
import { byText, clickupItemOf, fieldRowsOf } from './clickup-item.js';
import { type ClickupCall, type ClickupScope, type ClickupTask, listTasks, scopeKey, textOf } from './clickup-queries.js';
import { mergeOutside, outsideOf, putOutside, readWaited } from './clickup-outside.js';
import { readScope, readScopeStatuses } from './clickup-structure.js';
import { type ItemRows, type ItemsDb, scopeItems, writeFields, writeItem, writeListing } from './item-sync.js';

export type LostReason = 'deleted' | 'archived';
/** source is the reading account (clickup:<team>:<user id>), team ClickUp's own workspace. now stamps a lost scope. */
export interface ClickupSyncDeps {
  call: ClickupCall;
  db: ItemsDb & Pick<ReadModel, 'scope' | 'setScope'>;
  source: string;
  team: string;
  scope: ClickupScope;
  now?: () => number;
}
/** changed: a row was written or removed, or the listing, the fields or the lost stamp changed, so #1251 knows whether to emit readModel. */
export interface ClickupSyncResult { changed: boolean }

const LOST = 'lost';
const createdAt = (item: SourceItem): string => (typeof item.data.createdAt === 'string' ? item.data.createdAt : '');

/** The listing's order: the tasks' creation. ClickUp's orderindex is not documented as comparable between Lists. */
export const compareTasks = (a: SourceItem, b: SourceItem): number => byText(createdAt(a), createdAt(b)) || byText(a.nodeId, b.nodeId);

/** Why a pass found the scope gone, while it is. */
export function lostReason(db: Pick<ReadModel, 'scope'>, source: string, scope: string): LostReason | undefined {
  const reason = db.scope(source, scope, LOST)?.cursor;
  return reason === 'deleted' || reason === 'archived' ? reason : undefined;
}

/** What the stamp is written with: a resolve has no team or call to hand (#1247). */
export interface LostStamp { db: Pick<ReadModel, 'scope' | 'setScope'>; source: string; scope: ClickupScope; now?: () => number }

/** Stamps the scope as lost, or clears it with null; whether it changed. Written only when the reason changes, so synced_at is the time the
 * scope was first found gone. A pass and resolveFields (#1247) both write it. */
export function writeLost({ db, source, scope, now = Date.now }: LostStamp, reason: LostReason | null): boolean {
  if ((lostReason(db, source, scopeKey(scope)) ?? null) === reason) return false;
  db.setScope(source, scopeKey(scope), LOST, { cursor: reason, etag: null, syncedAt: new Date(now()).toISOString() });
  return true;
}

function idOf(task: ClickupTask): string {
  const id = textOf(task.id);
  if (id === undefined) throw new WireError('clickup task id');
  return id;
}

// One row per task, the later read winning: a page number repeats a task when others enter before it
const rowsOf = ({ source, scope }: ClickupSyncDeps, tasks: readonly ClickupTask[]): ItemRows[] =>
  [...new Map(tasks.map((t) => [idOf(t), clickupItemOf(source, scopeKey(scope), t)])).values()];

// The first page's newest time: an edit made while the later pages were read is newer than it, so the next round still finds it
function newestOf(deps: ClickupSyncDeps, pages: readonly ClickupTask[][], floor: string | null): string | null {
  return rowsOf(deps, pages[0] ?? []).reduce((max, { item }) => (max === null || item.updatedAt > max ? item.updatedAt : max), floor);
}

// The cursor's time, or undefined when there is none or it does not parse: then only a pass can set one
function sinceOf(cursor: string | null): number | undefined {
  const at = Date.parse(cursor ?? '');
  return Number.isFinite(at) ? at : undefined;
}

// Only rows still under this scope: one another scope's sync took over meanwhile is that one's. The ids of the ones that went
function removeTasks({ db, source, scope }: ClickupSyncDeps, ids: readonly string[]): string[] {
  const own = db.items.items(source, ids).filter((s) => s.item.scope === scopeKey(scope)).map((s) => s.item.nodeId);
  if (own.length > 0) db.items.removeItems(source, own);
  return own;
}

// An archived task leaves the rows, and a task that waits on it would hold again until a pass reads it (#1255): the answer already tells it
function removeArchived(deps: ClickupSyncDeps, archived: ReadonlyMap<string, ClickupTask>, readAt: string): boolean {
  const { db, source, scope } = deps;
  const removed = removeTasks(deps, [...archived.keys()]);
  for (const id of removed) putOutside({ db, source, scope: scopeKey(scope) }, id, outsideOf(id, { ...archived.get(id), archived: true }, readAt));
  return removed.length > 0;
}

/** One round (#1246): what changed since the cursor, then what was archived since it. Everything is read and mapped first and written in one
 * transaction, so any failure (a 429 among them) stores nothing and leaves the cursor. The archived read comes last, and wins: a task in both was
 * archived in between. Its times never move the cursor, which would pass an edit the first read had not seen.
 * A task that leaves the answer between two pages can hide another one until the next pass. */
export async function syncScope(deps: ClickupSyncDeps): Promise<ClickupSyncResult> {
  const { call, db, source, team, scope, now = Date.now } = deps;
  const key = scopeKey(scope);
  const cursor = db.items.cursor(source, key);
  const updatedSince = sinceOf(cursor);
  if (updatedSince === undefined) return passScope(deps);
  const pages = await listTasks(call, team, scope, { orderBy: 'updated', updatedSince });
  const readAt = new Date(now()).toISOString();
  const archivedTasks = (await listTasks(call, team, scope, { orderBy: 'updated', updatedSince, archived: true })).flat();
  const archived = new Map(archivedTasks.map((t): [string, ClickupTask] => [idOf(t), t]));
  const rows = rowsOf(deps, pages.flat()).filter((r) => !archived.has(r.item.nodeId));
  const next = newestOf(deps, pages, cursor);
  const changed = db.transaction(() => {
    const wrote = rows.map((r) => writeItem(db, r)).includes(true); // map, not some: every row is written
    const removed = removeArchived(deps, archived, readAt);
    const listed = writeListing(db, source, key, compareTasks);
    if (next !== null && next !== cursor) db.items.setCursor(source, key, next);
    return wrote || removed || listed;
  });
  return { changed };
}

interface Listing { pages: ClickupTask[][]; tasks: ClickupTask[]; gone: string[] }

// The whole scope and the stored ids it no longer answers. By creation, since an edit does not move a task in that order. A task that leaves the
// scope still shifts the ones after it, and one can slide over a page boundary unread: so over several pages only a second listing that misses it
// too lets a row go. An empty answer is a lost permission or a bad answer more often than an emptied scope (#568), so it removes nothing
async function listScope({ call, team, scope }: ClickupSyncDeps, storedIds: readonly string[]): Promise<Listing> {
  const missingFrom = (tasks: readonly ClickupTask[], ids: readonly string[]): string[] => {
    const answered = new Set(tasks.map(idOf));
    return answered.size === 0 ? [] : ids.filter((id) => !answered.has(id));
  };
  const pages = await listTasks(call, team, scope, { orderBy: 'created' });
  const first = pages.flat();
  const missing = missingFrom(first, storedIds);
  if (missing.length === 0 || pages.length === 1) return { pages, tasks: first, gone: missing };
  const second = (await listTasks(call, team, scope, { orderBy: 'created' })).flat();
  return { pages, tasks: [...first, ...second], gone: missingFrom(second, missing) };
}

/** The full pass (#1246): whole rows, since a dependency, a deletion and a lost List never move date_updated (findings §1, §2), and the statuses.
 * The first sync is one. The scope is read before its tasks: a lost one lists as empty. Only what was stored before the first request can be
 * removed, so a task the Hive creates meanwhile stays. A good cursor is left alone; a missing or unreadable one is set. The tasks outside the
 * scope that hold one of its own are read last (#1255), since nothing else tells when one is done, and once the rows are stored: rows kept in
 * memory over 20 slow reads would undo a dependency written meanwhile, which moves no date_updated. */
export async function passScope(deps: ClickupSyncDeps): Promise<ClickupSyncResult> {
  const { call, db, source, scope, now = Date.now } = deps;
  const key = scopeKey(scope);
  const storedIds = scopeItems(db, source, key).map((item) => item.nodeId);
  const read = await readScope(call, scope);
  const { state } = read;
  if (state !== 'live') return { changed: db.transaction(() => writeLost(deps, state)) };
  const statuses = await readScopeStatuses(call, scope, read);
  const { pages, tasks, gone } = await listScope(deps, storedIds);
  const rows = rowsOf(deps, tasks);
  const fields = fieldRowsOf(statuses, tasks);
  const next = newestOf(deps, pages, null);
  const isTrusted = tasks.length > 0 || storedIds.length === 0; // an empty answer over stored rows would drop their custom fields too
  const changed = db.transaction(() => {
    const wrote = rows.map((r) => writeItem(db, r)).includes(true);
    const removed = removeTasks(deps, gone).length > 0;
    const fieldsChanged = isTrusted && writeFields(db, source, key, fields);
    const listed = writeListing(db, source, key, compareTasks);
    const found = writeLost(deps, null);
    if (next !== null && sinceOf(db.items.cursor(source, key)) === undefined) db.items.setCursor(source, key, next);
    return wrote || removed || fieldsChanged || listed || found;
  });
  const outside = { call, db, source, scope: key, now };
  const waited = await readWaited(outside, scopeItems(db, source, key));
  const outsideChanged = db.transaction(() => mergeOutside(outside, waited, scopeItems(db, source, key)));
  return { changed: changed || outsideChanged };
}
