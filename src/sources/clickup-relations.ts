import { BadBlockerRefError, BlockerRefNotFoundError, CircularBlockerError, RelationRereadError, SelfBlockerError } from '../blocker-errors.js';
import { ItemNotOnSourceError } from '../field-values.js';
import type { ReadModel } from '../read-model/db.js';
import { WireError } from '../read-model/normalize.js';
import type { JsonValue, SourceItem } from '../read-model/source-items.js';
import type { BlockerChange, BlockerRef, BlockerWrite, ItemBlockers, SourceItem as SourceTask } from '../types.js';
import { isEcode, isNotFound, isOutOfReach } from './clickup-fetch.js';
import { byText, clickupItemOf, dependenciesOf } from './clickup-item.js';
import { dependenciesAt, type Dependency, isDoneType, linkedIdsAt, outsideOf, type OutsideTask, putOutside, readOutside, shownId, storedOutside } from './clickup-outside.js';
import { type ClickupCall, type ClickupTask, deleteDependency, postDependency, readTask, readTaskByCustomId, textOf } from './clickup-queries.js';
import { type ClickupRefName, clickupRefName, clickupRefs } from './clickup-refs.js';
import { scopeItems, writeItem } from './item-sync.js';

// Blockers from a ClickUp task's dependencies (#1255): what a task shows and what gates its start. A dependency names the other task only by
// id; its title and whether it is done come from what the read model knows of it. Linked tasks never block and stay out

/** What a dependency needs of the other task. */
export interface OtherTask { key: string; title: string; isDone: boolean }
/** undefined when nothing is known of it: it shows by id, and holds. */
export type OtherOf = (id: string) => OtherTask | undefined;
export const NO_OTHERS: OtherOf = () => undefined;
/** The rows of one account, and the scope whose listing is read. */
export interface RowsStore { db: Pick<ReadModel, 'items' | 'transaction' | 'scope' | 'setScope'>; source: string; scope: string }

const CIRCULAR = 'DEPENDS_012';
const FOUND_MAX = 8; // the add row's list (#57), as GitHub's and Jira's

const titleOf = ({ data }: SourceItem): string => (typeof data.title === 'string' ? data.title : '');
const otherOfRow = (row: SourceItem): OtherTask => ({ key: row.key, title: titleOf(row), isDone: isDoneType(row.data.statusType) });
export const refOf = (id: string, other: OtherTask | undefined): BlockerRef => ({ id: other?.key ?? shownId(id), title: other?.title ?? '', state: other?.isDone === true ? 'closed' : 'open' });

/** Every task these dependencies and links name, each once: the ids one store read asks for. Links (#1257) name the other task by id too. */
export const otherIds = (dependencies: readonly JsonValue[], linked: readonly JsonValue[] = []): string[] =>
  [...new Set([...dependencies.flatMap((value) => dependenciesAt(value).flatMap((d) => [d.taskId, d.dependsOn])), ...linked.flatMap(linkedIdsAt)])];

/** The other tasks from one read of the rows and one of the snapshot. The scope's own row first. A deleted one beats a row of another scope,
 * whose pass has not missed it yet; otherwise the newer of the two, and the snapshot on a tie, since only it knows a task was archived. */
export function othersOf(store: RowsStore | undefined, ids: readonly string[]): OtherOf {
  if (store === undefined || ids.length === 0) return NO_OTHERS;
  const rows = new Map(store.db.items.items(store.source, ids).map(({ item }): [string, SourceItem] => [item.nodeId, item]));
  const outside = storedOutside(store);
  return (id) => {
    const row = rows.get(id);
    const entry = outside.get(id);
    if (row === undefined) return entry;
    const isRowFirst = row.scope === store.scope || entry === undefined || (!entry.isGone && row.updatedAt > entry.updatedAt);
    return isRowFirst ? otherOfRow(row) : entry;
  };
}

/** A task's blockers from its dependencies, as a row's data holds them and in their order. */
export function blockersOf(id: string, dependencies: unknown, otherOf: OtherOf): ItemBlockers {
  const read = dependenciesAt(dependencies);
  const refs = (ids: readonly string[]): BlockerRef[] => [...new Set(ids)].map((other) => refOf(other, otherOf(other)));
  return { blockedBy: refs(read.filter((d) => d.taskId === id).map((d) => d.dependsOn)), blocking: refs(read.filter((d) => d.dependsOn === id).map((d) => d.taskId)) };
}

/** The add row's suggestions (#57): the scope's stored tasks whose title, custom id or internal id holds the text, case-blind, open and closed,
 * the latest updated first. Never a call to ClickUp, whose API has no search by text. */
export function findBlockers(store: RowsStore | undefined, itemId: string, text: string): BlockerRef[] {
  const needle = text.trim().toLowerCase();
  if (store === undefined || needle === '') return [];
  const holds = (row: SourceItem): boolean => [titleOf(row), row.key, row.nodeId].some((t) => t.toLowerCase().includes(needle));
  return scopeItems(store.db, store.source, store.scope).filter((row) => row.nodeId !== itemId && holds(row))
    .sort((a, b) => byText(b.updatedAt, a.updatedAt)).slice(0, FOUND_MAX).map((row) => refOf(row.nodeId, otherOfRow(row)));
}

/** What a write runs on (#1255), built by the adapter per account. entryOf: the task as listItems would answer it, or undefined when it would not
 * list it; the adapter maps it, so the two never disagree on what a task is. No store (headless): nothing is stored, and no entry answered. */
export interface RelationsContext {
  call: ClickupCall; team: string; store?: RowsStore;
  entryOf(task: ClickupTask, otherOf: OtherOf): SourceTask | undefined;
}
interface Named { id: string; key: string }
/** The other tasks a relate read live, which beat what is stored of them. */
type Live = ReadonlyMap<string, OutsideTask>;

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
function idOf(task: ClickupTask): string {
  const id = textOf(task.id);
  if (id === undefined) throw new WireError('clickup task id');
  return id;
}

// The ref's task by how it is named. One of another team is nothing here: the lookup always asks this one, where the id may be another task's
function nameOf({ team }: RelationsContext, ref: string): ClickupRefName {
  const name = clickupRefName(ref);
  if (name === undefined) throw new BadBlockerRefError(ref, clickupRefs.forms);
  if (name.team !== undefined && name.team !== team) throw new BlockerRefNotFoundError(ref);
  return name;
}

// The key first: it is what the Hive shows
const matchOf = (tasks: readonly Named[], name: ClickupRefName): string | undefined =>
  (tasks.find((t) => t.key === name.customId) ?? tasks.find((t) => t.id === name.id))?.id;

async function readNamed({ call, team }: RelationsContext, ref: string, { customId, id }: ClickupRefName): Promise<ClickupTask> {
  const reads = [
    ...(customId === undefined ? [] : [() => readTaskByCustomId(call, team, customId)]), ...(id === undefined ? [] : [() => readTask(call, id)]),
  ];
  for (const read of reads) {
    try {
      return await read();
    } catch (err) {
      if (!isNotFound(err) && !isOutOfReach(err)) throw err;
    }
  }
  throw new BlockerRefNotFoundError(ref);
}

const knownOf = (ctx: RelationsContext, dependencies: readonly Dependency[], live: Live): OtherOf => {
  const stored = othersOf(ctx.store, [...new Set(dependencies.flatMap((d) => [d.taskId, d.dependsOn]))]);
  return (id) => live.get(id) ?? stored(id);
};

// The other task's id, and its read when it took one. A removal looks among the task's own dependencies first: a blocker that is deleted or
// out of reach answers no lookup, and could never be removed
async function findOther(ctx: RelationsContext, own: Named, dependencies: readonly Dependency[], change: BlockerChange, name: ClickupRefName): Promise<{ id: string; live: Live }> {
  const none: Live = new Map();
  if (change.action === 'remove') {
    const otherOf = knownOf(ctx, dependencies, none);
    const ids = change.kind === 'blockedBy' ? dependencies.filter((d) => d.taskId === own.id).map((d) => d.dependsOn) : dependencies.filter((d) => d.dependsOn === own.id).map((d) => d.taskId);
    const held = matchOf(ids.map((id) => ({ id, key: otherOf(id)?.key ?? shownId(id) })), name);
    if (held !== undefined) return { id: held, live: none };
  }
  const rows = ctx.store === undefined ? [] : scopeItems(ctx.store.db, ctx.store.source, ctx.store.scope).map((row) => ({ id: row.nodeId, key: row.key }));
  const stored = matchOf([own, ...rows], name);
  if (stored !== undefined) return { id: stored, live: none };
  const task = await readNamed(ctx, change.ref, name);
  const id = idOf(task);
  return { id, live: new Map([[id, outsideOf(id, task, new Date().toISOString())]]) };
}

async function send({ call }: RelationsContext, { action, kind }: BlockerChange, own: string, other: string): Promise<void> {
  if (action === 'remove') return kind === 'blockedBy' ? deleteDependency(call, own, other) : deleteDependency(call, other, own);
  try {
    await postDependency(call, own, kind === 'blockedBy' ? { depends_on: other } : { dependency_of: other });
  } catch (err) {
    throw isEcode(err, CIRCULAR) ? new CircularBlockerError() : err;
  }
}

// A live read over the row the task has, in that row's scope, and whether it is this one's. With no row it gets none: a task of an archived List
// still answers, and storing it would bring back what the pass removed (#1247)
function keepRow(store: RowsStore | undefined, id: string, task: ClickupTask | undefined): boolean {
  const scope = store?.db.items.items(store.source, [id])[0]?.item.scope;
  if (store === undefined || scope === undefined) return false;
  if (task !== undefined) store.db.transaction(() => writeItem(store.db, clickupItemOf(store.source, scope, task), 'write'));
  return scope === store.scope;
}

// A dependency moves neither task's date_updated (findings §2): read again here, the other one is held, or freed, with no pass in between
async function rereadOther({ call, store }: RelationsContext, id: string): Promise<OutsideTask> {
  const before = store === undefined ? undefined : storedOutside(store).get(id);
  const { entry, task } = await readOutside(call, id, before);
  if (!keepRow(store, id, task) && store !== undefined) putOutside(store, id, entry);
  return entry;
}

// The write has landed, so any failure says so, with the blockers read so far
async function reread(ctx: RelationsContext, own: string, other: string, live: Live): Promise<BlockerWrite> {
  let blockers: ItemBlockers | undefined;
  try {
    const task = await readTask(ctx.call, own);
    const dependencies = dependenciesOf(task);
    const isOwn = keepRow(ctx.store, own, task);
    blockers = blockersOf(own, dependencies, knownOf(ctx, dependencies, live));
    const otherOf = knownOf(ctx, dependencies, new Map([[other, await rereadOther(ctx, other)]]));
    const entry = isOwn ? ctx.entryOf(task, otherOf) : undefined;
    return { blockers: blockersOf(own, dependencies, otherOf), ...(entry === undefined ? {} : { entry }) };
  } catch (err) {
    throw new RelationRereadError(errorMessage(err), blockers);
  }
}

/** One dependency added or removed on a ClickUp task (#1255), under the contract of GitHub's relateItem (#56): the relation already as asked
 * sends nothing and answers the blockers read, so a double click is harmless. */
export async function relate(ctx: RelationsContext, itemId: string, change: BlockerChange): Promise<BlockerWrite> {
  const name = nameOf(ctx, change.ref);
  const task = await readTask(ctx.call, itemId).catch((err: unknown) => { throw isNotFound(err) ? new ItemNotOnSourceError(itemId) : err; });
  const own = idOf(task);
  // ClickUp may have what the row has not: a change made there, or one whose re-read failed. Before the lookup, so a later write is never undone
  keepRow(ctx.store, own, task);
  const dependencies = dependenciesOf(task);
  const { id: other, live } = await findOther(ctx, { id: own, key: textOf(task.custom_id) ?? shownId(own) }, dependencies, change, name);
  if (other === own) throw new SelfBlockerError();
  const [waiting, on] = change.kind === 'blockedBy' ? [own, other] : [other, own];
  const isHeld = dependencies.some((d) => d.taskId === waiting && d.dependsOn === on);
  if (isHeld === (change.action === 'add')) return { blockers: blockersOf(own, dependencies, knownOf(ctx, dependencies, live)) };
  await send(ctx, change, own, other);
  return reread(ctx, own, other, live);
}
