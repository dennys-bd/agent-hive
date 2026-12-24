import type { ClickupCredential } from '../credentials.js';
import type { Logger } from '../log.js';
import type { ReadModel } from '../read-model/db.js';
import { CreateRefusedError } from '../source-create.js';
import { SourceNotConnectedError } from '../source-errors.js';
import type { Citation } from '../tasks.js';
import { matchesRules } from '../task-filter.js';
import type {
  BlockerChange, BlockerRef, BlockerWrite, CreatedRef, ItemAction, ProjectView, ReadOptions, RelationChange, RelationWrite, Source, SourceItem, SourceItemRead, SourceTree,
  TaskComment,
} from '../types.js';
import { type ClickupCreateDeps, type ClickupParent, clickupCreateDepth, createClickupTask, parentOfRow, readClickupCreateOptions } from './clickup-create.js';
import { type ClickupKept, createClickupFields } from './clickup-fields.js';
import { isEcode, isNotFound, isOutOfReach } from './clickup-fetch.js';
import { close, leave } from './clickup-actions.js';
import { clickupItemOf } from './clickup-item.js';
import { type ClickupSourceConfig, type Columns, columnsOf, commentUrl, isListed, listedTasks, listedWithTree, storedRows, taskOf, taskUrl } from './clickup-listing.js';
import { clickupProject } from './clickup-project.js';
import { clickupProjectItem } from './clickup-project-item.js';
import { type ClickupCall, type ClickupScope, type ClickupTask, editComment, postComment, putStatus, readComments, readTask, readUser, scopeKey } from './clickup-queries.js';
import { setRelation } from './clickup-links.js';
import { findBlockers, otherIds, othersOf, type RelationsContext, relate, type RowsStore } from './clickup-relations.js';
import { scopeOf } from './clickup-scope.js';
import { type ClickupScopeRead, isInScope, lostText, readLiveScope, readOwnScope, readScopeLists, readScopeStatuses, scopeName } from './clickup-structure.js';
import { compareTasks, lostReason, writeLost } from './clickup-sync.js';
import { clickupLinks } from './clickup-tree.js';
import type { StoredRow } from './item-listing.js';
import { type ItemRows, writeItem, writeListing } from './item-sync.js';
import { inPlace, withTree } from './jira-tree.js';

export type { ClickupSourceConfig } from './clickup-listing.js';

const FORMER_USER = 'Former user'; // as on Jira: a deleted account leaves its comments
const NO_STATUS = 'ITEM_114';

/** What a ClickUp adapter is built from (#1247): the team's call, its stored login, the name writer and the read model #1251 fills. */
export interface ClickupAdapterDeps {
  call: ClickupCall;
  credential(): Promise<ClickupCredential | undefined>;
  renewName(userId: string, name: string): Promise<void>;
  log?: Pick<Logger, 'warn'>;
  items?: { db: Pick<ReadModel, 'items' | 'transaction' | 'scope' | 'setScope'> }; // absent (headless, setup mode): nothing is listed
}

// user: the timezone a day is read in (#1253), from resolveFields' read of the user or the first field read; the source's only cache
interface Context { source: ClickupSourceConfig; cited: Citation[]; deps: ClickupAdapterDeps; scope: ClickupScope; columns: Columns; user: { timezone?: Promise<string | undefined> } }

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const rowsOf = ({ source }: Context, cred: ClickupCredential): string => `clickup:${source.team}:${cred.userId}`; // the key the sync writes under (#1246)

async function account({ source, deps }: Context): Promise<ClickupCredential> {
  const cred = await deps.credential();
  if (cred === undefined) throw new SourceNotConnectedError(`clickup:${source.team}`);
  return cred;
}

// The core compares columns exactly: a task moved under one spelling would come back under the other and be placed again
function checkSpelling({ cited, columns }: Context): void {
  const other = cited.find(({ column }) => columns.get(column.toLowerCase()) !== column)?.column;
  if (other !== undefined) throw new Error(`"${other}" and "${columns.get(other.toLowerCase())}" are the same ClickUp status: write it one way in every stage`);
}

async function checkLists({ source, cited, deps, scope }: Context, read: ClickupScopeRead): Promise<void> {
  const { listIds, statuses } = await readScopeLists(deps.call, scope, read);
  const known = new Set(statuses.map((s) => s.name.toLowerCase()));
  const missing = cited.find(({ column }) => !known.has(column.toLowerCase()));
  if (missing !== undefined) throw new Error(`"${missing.column}" is not a status of ${scopeName(scope)}: ${statuses.map((s) => s.name).join(', ')}`);
  if (!listIds.includes(source.createList)) throw new Error(`createList ${source.createList} is not a list of ${scopeName(scope)}`);
}

// Another user is reconnecting's business: the store key hangs on the user id. Best effort, since the name only serves @me: a credentials write
// that fails must not mark a valid source as broken
async function renewName(ctx: Context, cred: ClickupCredential): Promise<void> {
  const { source, deps } = ctx;
  const me = await readUser(deps.call);
  ctx.user.timezone = Promise.resolve(me.timezone);
  if (me.id !== cred.userId || me.name === undefined || me.name === cred.name) return;
  await deps.renewName(me.id, me.name).catch((err: unknown) => deps.log?.warn(`clickup:${source.team}: user name not renewed (${errorMessage(err)})`));
}

// Read once; a failed read is not kept, so the next field read tries again
function timezone(ctx: Context): Promise<string | undefined> {
  const read = ctx.user.timezone ?? readUser(ctx.deps.call).then((me) => me.timezone);
  ctx.user.timezone = read.catch((err: unknown) => {
    ctx.user.timezone = undefined;
    throw err;
  });
  return ctx.user.timezone;
}

const storeOf = (ctx: Context, cred: ClickupCredential): RowsStore | undefined =>
  (ctx.deps.items === undefined ? undefined : { db: ctx.deps.items.db, source: rowsOf(ctx, cred), scope: scopeKey(ctx.scope) });

// A lost scope resolves: a rejection at boot would open the settings form and stop every source. listItems shows it instead, from the stamp
async function resolveFields(ctx: Context): Promise<void> {
  const { source, deps, scope } = ctx;
  const cred = await account(ctx);
  checkSpelling(ctx);
  const read = await readOwnScope(deps.call, scope);
  const lost = read.state === 'live' ? null : read.state;
  if (deps.items !== undefined) writeLost({ db: deps.items.db, source: rowsOf(ctx, cred), scope }, lost);
  if (lost !== null) return deps.log?.warn(`clickup:${source.team}: ${lostText(scope, lost)}`);
  await checkLists(ctx, read);
  await renewName(ctx, cred);
}

// The tree members ride along (#1258), so tree() answers what this listing left out
async function listItems(ctx: Context): Promise<{ tasks: SourceItem[]; tree?: SourceTree }> {
  const { source, scope, columns } = ctx;
  const cred = await account(ctx);
  const store = storeOf(ctx, cred);
  if (store === undefined) return { tasks: [] };
  const lost = lostReason(store.db, store.source, store.scope);
  if (lost !== undefined) throw new Error(lostText(scope, lost));
  return listedWithTree(store, source, columns, cred.name);
}

// #1258: one task's tree read over the stored listing with it in its place, so a single read's links equal the next listing's
const withLinks = ({ source }: Context, store: RowsStore | undefined, rows: ItemRows, task: SourceItem): SourceItem =>
  withTree(task, clickupLinks(inPlace<StoredRow>(storedRows(store), rows), source).get(rows.item.nodeId), source);

// #191: boot hydrates every stored task and must never reject; the first poll applies the filter
async function stored(ctx: Context): Promise<SourceItem[]> {
  const cred = await ctx.deps.credential();
  const store = cred === undefined ? undefined : storeOf(ctx, cred);
  return store === undefined ? [] : listedTasks(store, ctx.source, ctx.columns);
}

// A read lands only over the row the task already has in this scope (#1256, as a relation's re-read does, #1255), never as a new row: a task of
// an archived List still answers 200 with archived false (findings §1), and a new row would bring back one the pass removed. A closed status is
// a status like any other, so `closed` is never answered
async function item(ctx: Context, itemId: string): Promise<SourceItemRead> {
  const { source, deps, scope, columns } = ctx;
  const cred = await account(ctx);
  let read: ClickupTask;
  try {
    read = await readTask(deps.call, itemId);
  } catch (err) {
    if (isNotFound(err)) return { reason: 'gone' };
    throw err;
  }
  const rowsKey = rowsOf(ctx, cred);
  const rows = clickupItemOf(rowsKey, scopeKey(scope), read);
  const store = storeOf(ctx, cred);
  const task = taskOf(rows, source, columns, othersOf(store, otherIds([rows.item.data.dependencies], [rows.item.data.linkedIds])));
  if (!(await isInScope(deps.call, scope, rows.item.data))) return { reason: 'project', item: task.item };
  const entry = withLinks(ctx, store, rows, task);
  storeOverOwnRow(ctx, rowsKey, itemId, rows); // #1256: so the next round's listing does not bring back the row this read replaced
  const isShown = read.archived !== true && isListed(entry, source, columns, cred.name);
  return { reason: isShown ? 'listing' : 'filter', entry };
}

// #1256: the one rule both a re-read and a write (move, field) follow: only over a row of this scope, inside a transaction.
// Answers whether the row was this scope's, which keep needs for the entry
function storeOverOwnRow(ctx: Context, rowsKey: string, itemId: string, rows: ReturnType<typeof clickupItemOf>): boolean {
  const db = ctx.deps.items?.db;
  const isOwn = db !== undefined && db.items.items(rowsKey, [itemId])[0]?.item.scope === scopeKey(ctx.scope);
  if (isOwn) db.transaction(() => writeItem(db, rows, 'write'));
  return isOwn;
}

// The move answers the task read after it: the re-read keeps a round read before the move from moving the task back
async function move(ctx: Context, itemId: string, column: string): Promise<ClickupTask> {
  const { deps } = ctx;
  const source = rowsOf(ctx, await account(ctx));
  try {
    await putStatus(deps.call, itemId, column);
  } catch (err) {
    const key = deps.items?.db.items.items(source, [itemId])[0]?.item.key;
    if (isEcode(err, NO_STATUS)) throw new Error(`${key ?? `CU-${itemId}`}: its ClickUp list has no status "${column}"`);
    throw err;
  }
  return readTask(deps.call, itemId);
}

// Stored only over a row of this scope, as item's comment says; the entry only for a task listItems lists
async function keep(ctx: Context, read: ClickupTask): Promise<ClickupKept> {
  const { source, scope, columns } = ctx;
  const cred = await account(ctx);
  const rowsKey = rowsOf(ctx, cred);
  const rows = clickupItemOf(rowsKey, scopeKey(scope), read);
  const isOwn = storeOverOwnRow(ctx, rowsKey, rows.item.nodeId, rows);
  const entry = taskOf(rows, source, columns, othersOf(storeOf(ctx, cred), otherIds([rows.item.data.dependencies])));
  const out = matchesRules(source.filter, entry.item, cred.name) ? undefined : 'filter';
  const isEntry = isOwn && read.archived !== true && isListed(entry, source, columns, cred.name);
  return { row: clickupProjectItem(rows, entry, out), ...(isEntry ? { entry } : {}) };
}

// What setColumn does: the move, then the read after it stored
async function setColumn(ctx: Context, itemId: string, column: string): Promise<void> {
  await keep(ctx, await move(ctx, itemId, column));
}

// reason and duplicateOf have no ClickUp counterpart: every close is the move to the List's closed status, as Jira's. Remove has no Project to leave
async function apply(ctx: Context, itemId: string, action: ItemAction): Promise<void> {
  const { deps, scope } = ctx;
  const actionCtx = { call: deps.call, source: rowsOf(ctx, await account(ctx)), scope: scopeKey(scope), ...(deps.items === undefined ? {} : { db: deps.items.db }) };
  if (action.type === 'close') return close(actionCtx, itemId, (column) => setColumn(ctx, itemId, column));
  if (action.type === 'delete' || action.type === 'archive') return leave(actionCtx, itemId, action.type);
  throw new Error(`"${action.type}" is not an action of a clickup source`);
}

async function settingsOptions(ctx: Context): Promise<string[]> {
  await account(ctx);
  const read = await readLiveScope(ctx.deps.call, ctx.scope);
  return (await readScopeStatuses(ctx.deps.call, ctx.scope, read)).map((s) => s.name);
}

// Read live each time the panel opens, never stored
async function comments(ctx: Context, itemId: string): Promise<TaskComment[]> {
  await account(ctx);
  return (await readComments(ctx.deps.call, itemId)).map((c) => ({ author: c.author ?? FORMER_USER, createdAt: c.created, body: c.body, url: taskUrl(itemId) }));
}

async function found(ctx: Context, itemId: string, text: string): Promise<BlockerRef[]> {
  return findBlockers(storeOf(ctx, await account(ctx)), itemId, text);
}

// What a write of a dependency runs on (#1255), under the account that makes it
function relations(ctx: Context, cred: ClickupCredential): RelationsContext {
  const { source, deps, scope, columns } = ctx;
  const store = storeOf(ctx, cred);
  return {
    call: deps.call, team: source.team, ...(store === undefined ? {} : { store }),
    entryOf: (read, otherOf) => {
      const rows = clickupItemOf(rowsOf(ctx, cred), scopeKey(scope), read);
      const stored = othersOf(store, otherIds([rows.item.data.dependencies], [rows.item.data.linkedIds]));
      const entry = withLinks(ctx, store, rows, taskOf(rows, source, columns, (id) => otherOf(id) ?? stored(id)));
      return read.archived !== true && isListed(entry, source, columns, cred.name) ? entry : undefined;
    },
  };
}

async function related(ctx: Context, itemId: string, change: BlockerChange): Promise<BlockerWrite> {
  return relate(relations(ctx, await account(ctx)), itemId, change);
}

// #1259: the stored row when the sync has one, else one live read; a row with no List is read live too, since the scope check needs it.
// A gone parent is a refusal with nothing written, as on Jira; ClickUp answers 401 OAUTH_027 for an id that never existed, so that is one too
async function parentOf(ctx: Context, cred: ClickupCredential, id: string): Promise<ClickupParent> {
  const stored = ctx.deps.items?.db.items.items(rowsOf(ctx, cred), [id])[0]?.item;
  if (stored !== undefined && typeof stored.data.listId === 'string') return parentOfRow(stored);
  const read = await readTask(ctx.deps.call, id).catch((err: unknown) => {
    throw isNotFound(err) || isOutOfReach(err) ? new CreateRefusedError(`parent ${id} is not a task ClickUp has`) : err;
  });
  return parentOfRow(clickupItemOf(rowsOf(ctx, cred), scopeKey(ctx.scope), read).item);
}

// Unlike setColumn's, never guarded by an existing row: a new task has none, and createList and the parent are checked to be in the scope.
// The listing is rebuilt too, as Jira's placeNew does: listItems reads it, and the poll that follows the create must list the task
function place(ctx: Context, cred: ClickupCredential, read: ClickupTask): void {
  const db = ctx.deps.items?.db;
  if (db === undefined) return; // headless: nothing is listed, so nothing to store
  const source = rowsOf(ctx, cred);
  const rows = clickupItemOf(source, scopeKey(ctx.scope), read);
  db.transaction(() => {
    writeItem(db, rows, 'write');
    writeListing(db, source, scopeKey(ctx.scope), compareTasks);
  });
}

const createDeps = (ctx: Context, cred: ClickupCredential): ClickupCreateDeps => ({
  call: ctx.deps.call, createList: ctx.source.createList, scope: ctx.scope,
  parentOf: (id) => parentOf(ctx, cred, id), place: (read) => place(ctx, cred, read),
});

async function created(ctx: Context, fields: Parameters<NonNullable<Source['create']>>[0]): Promise<{ itemId: string; ref: CreatedRef }> {
  return createClickupTask(createDeps(ctx, await account(ctx)), fields);
}

async function depthUnder(ctx: Context, itemId: string): Promise<number> {
  const cred = await account(ctx);
  return clickupCreateDepth((id) => parentOf(ctx, cred, id), itemId);
}

async function createOptions(ctx: Context): Promise<{ statuses: string[]; labels: string[] }> {
  await account(ctx);
  return readClickupCreateOptions(ctx.deps.call, ctx.source.createList, ctx.source.scope.space);
}

async function commented(ctx: Context, itemId: string, body: string): Promise<void> {
  await account(ctx);
  await postComment(ctx.deps.call, itemId, body);
}

async function linked(ctx: Context, itemId: string, change: RelationChange): Promise<RelationWrite> {
  return setRelation(relations(ctx, await account(ctx)), itemId, change);
}

/** A ClickUp source (#1247): it lists from the read model, with its task tree (#1258), and calls ClickUp only to resolve, read one task, move
 * it, close, delete or archive it (#1250), write its dependencies (#1255) and its links (#1257), read its comments, read and write its fields
 * (#1253), and create a task or a comment (#1259). */
export function createClickupSource(source: ClickupSourceConfig, cited: Citation[], deps: ClickupAdapterDeps): Source {
  const ctx: Context = { source, cited, deps, scope: scopeOf(source.scope), columns: columnsOf(cited), user: {} };
  let tree: SourceTree | undefined; // #1213, #1258: what the last listItems left out of its tasks' trees
  const fields = createClickupFields({
    call: deps.call, team: source.team, timezone: () => timezone(ctx), keep: (read) => keep(ctx, read), move: (itemId, column) => move(ctx, itemId, column), now: Date.now,
  });
  // the login is checked first, so an unconnected source rejects before any call, as every other read does
  const connected = async <T>(run: () => Promise<T>): Promise<T> => {
    await account(ctx);
    return run();
  };
  // #1254: only handed with a store, as Jira's: without one the route answers 404
  const { items } = deps;
  const project = items === undefined ? undefined : async (options?: ReadOptions): Promise<ProjectView> => {
    const cred = await account(ctx);
    const { team } = source;
    return clickupProject({ call: deps.call, db: items.db, rows: rowsOf(ctx, cred), team, scope: ctx.scope, source, columns: ctx.columns, me: cred.name }, options);
  };
  return {
    resolveFields: () => resolveFields(ctx),
    listItems: async () => {
      const listed = await listItems(ctx);
      if (listed.tree !== undefined) tree = listed.tree;
      return listed.tasks;
    },
    tree: () => tree,
    stored: () => stored(ctx),
    item: (itemId) => item(ctx, itemId),
    setColumn: (itemId, column) => setColumn(ctx, itemId, column),
    fieldsOf: (itemId, options) => connected(() => fields.fieldsOf(itemId, options)),
    setField: (itemId, field, value) => connected(() => fields.setField(itemId, field, value)),
    apply: (itemId, action) => apply(ctx, itemId, action),
    settingsOptions: () => settingsOptions(ctx),
    comments: (itemId) => comments(ctx, itemId),
    relate: (itemId, change) => related(ctx, itemId, change),
    findBlockers: (itemId, text) => found(ctx, itemId, text),
    create: (fields) => created(ctx, fields),
    createOptions: () => createOptions(ctx),
    createDepth: (itemId) => depthUnder(ctx, itemId),
    comment: (itemId, body) => commented(ctx, itemId, body),
    setRelation: (itemId, change) => linked(ctx, itemId, change),
    documents: {
      create: async (itemId, body) => {
        await account(ctx);
        const id = await postComment(deps.call, itemId, body);
        return { id, url: commentUrl(itemId, id) };
      },
      edit: async (itemId, id, body) => {
        await account(ctx);
        return (await editComment(deps.call, id, body)) ? { id, url: commentUrl(itemId, id) } : undefined;
      },
    }, // #1262
    ...(project === undefined ? {} : { project }),
  };
}
