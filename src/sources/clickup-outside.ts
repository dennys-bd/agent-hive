import type { ReadModel } from '../read-model/db.js';
import type { SourceItem } from '../read-model/source-items.js';
import { isNotConnected, isRateLimited } from '../source-errors.js';
import { isNotFound, isOutOfReach } from './clickup-fetch.js';
import { byText } from './clickup-item.js';
import { type ClickupCall, type ClickupTask, isoOfMs, readTask, recordOf, recordsOf, textOf } from './clickup-queries.js';

// The tasks a dependency names that have no row in the scope (#1255): in another List, archived, deleted or out of reach. Only their title and
// state are kept, apart from source_items, so they never enter a listing nor take a row from another source's

const OUTSIDE = 'outside';
const READS_MAX = 20; // per pass, one request each: the token has 100 a minute, and the listings spend some

/** What the Hive keeps of one. updatedAt is ClickUp's, '' when the task was not answered; readAt is the Hive's clock when the read began. */
export interface OutsideTask { key: string; title: string; isDone: boolean; isGone: boolean; updatedAt: string; readAt: string }
/** By ClickUp's internal id. */
export type OutsideTasks = ReadonlyMap<string, OutsideTask>;
/** source is the reading account, scope the key of the one read: `list:901`. */
export interface OutsideStore { db: Pick<ReadModel, 'scope' | 'setScope'>; source: string; scope: string }
/** taskId waits on dependsOn. */
export interface Dependency { taskId: string; dependsOn: string }

/** How a task with no custom id shows, and one nothing is known of. */
export const shownId = (id: string): string => `CU-${id}`;
export const isDoneType = (type: unknown): boolean => type === 'done' || type === 'closed';

/** A row's data.dependencies, read leniently: an entry of another shape is none. */
export function dependenciesAt(value: unknown): Dependency[] {
  return recordsOf(value).flatMap((d) => {
    const [taskId, dependsOn] = [textOf(d.taskId), textOf(d.dependsOn)];
    return taskId === undefined || dependsOn === undefined ? [] : [{ taskId, dependsOn }];
  });
}

/** The other tasks of a task's links, as a row's data holds them (#1257): ids, sorted when stored. Anything else is no id. */
export const linkedIdsAt = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);

/** An answered task. An archived one counts as done: it is out of the work, as a deleted one is. */
export function outsideOf(id: string, task: ClickupTask, readAt: string): OutsideTask {
  return {
    key: textOf(task.custom_id) ?? shownId(id), title: textOf(task.name) ?? '',
    isDone: task.archived === true || isDoneType(recordOf(task.status)?.type), isGone: false, updatedAt: isoOfMs(task.date_updated) ?? '', readAt,
  };
}

/** One live read, with the task when ClickUp answered it. A deleted one holds nothing; one out of reach may be unfinished, so it stays open.
 * Both keep the name they had. Any other failure is the caller's. */
export async function readOutside(call: ClickupCall, id: string, before?: OutsideTask, now: () => number = Date.now): Promise<{ entry: OutsideTask; task?: ClickupTask }> {
  const readAt = new Date(now()).toISOString(); // before the read: of two that cross, the one that began later wins
  try {
    const task = await readTask(call, id);
    return { entry: outsideOf(id, task, readAt), task };
  } catch (err) {
    const isGone = isNotFound(err);
    if (!isGone && !isOutOfReach(err)) throw err;
    return { entry: { key: before?.key ?? shownId(id), title: before?.title ?? '', isDone: isGone, isGone, updatedAt: '', readAt } };
  }
}

function entryAt(value: unknown): OutsideTask[] {
  const { key, title, isDone, isGone, updatedAt, readAt } = recordOf(value) ?? {};
  if (typeof key !== 'string' || typeof title !== 'string' || typeof updatedAt !== 'string' || typeof readAt !== 'string') return [];
  return [{ key, title, isDone: isDone === true, isGone: isGone === true, updatedAt, readAt }];
}

function parsed(text: string | null | undefined): unknown {
  try {
    return JSON.parse(text ?? '{}') as unknown;
  } catch {
    return {}; // the next pass reads the tasks again
  }
}

export function storedOutside({ db, source, scope }: OutsideStore): OutsideTasks {
  const entries = Object.entries(recordOf(parsed(db.scope(source, scope, OUTSIDE)?.cursor)) ?? {});
  return new Map(entries.flatMap(([id, value]) => entryAt(value).map((entry): [string, OutsideTask] => [id, entry])));
}

// What the UI can show of them: a later read that found the same is no change, so a quiet pass emits nothing
const shownOf = (tasks: OutsideTasks): string => JSON.stringify([...tasks].map(([id, { key, title, isDone, isGone }]) => [id, key, title, isDone, isGone]));

function write(store: OutsideStore, before: OutsideTasks, next: OutsideTasks): boolean {
  const { db, source, scope } = store;
  const jsonOf = (tasks: OutsideTasks): string => JSON.stringify(Object.fromEntries(tasks));
  if (jsonOf(next) === jsonOf(before)) return false;
  db.setScope(source, scope, OUTSIDE, { cursor: jsonOf(next), etag: null, syncedAt: new Date().toISOString() });
  return shownOf(next) !== shownOf(before);
}

export function putOutside(store: OutsideStore, id: string, entry: OutsideTask): void {
  const before = storedOutside(store);
  write(store, before, new Map([...before, [id, entry]]));
}

/** The pass's reads (#1255): the tasks with no row in the scope that hold one of its `rows` still to be done. The never read first, then the ones
 * read longest ago. It never fails the pass: a limit or a lost login stops the reads, and the next round meets it by itself. */
export async function readWaited(deps: OutsideStore & { call: ClickupCall; now: () => number }, rows: readonly SourceItem[]): Promise<OutsideTasks> {
  const stored = storedOutside(deps);
  const ownIds = new Set(rows.map((row) => row.nodeId));
  const waited = rows.filter((row) => !isDoneType(row.data.statusType))
    .flatMap((row) => dependenciesAt(row.data.dependencies).filter((d) => d.taskId === row.nodeId).map((d) => d.dependsOn));
  const readAt = (id: string): string => stored.get(id)?.readAt ?? '';
  const due = [...new Set(waited)].filter((id) => !ownIds.has(id)).sort((a, b) => byText(readAt(a), readAt(b))).slice(0, READS_MAX);
  const read = new Map<string, OutsideTask>();
  for (const id of due) {
    const before = stored.get(id);
    const began = new Date(deps.now()).toISOString(); // before the read, as readOutside's: what a write stores meanwhile is later
    try {
      read.set(id, (await readOutside(deps.call, id, before, deps.now)).entry);
    } catch (err) {
      if (isRateLimited(err) || isNotConnected(err)) break;
      if (before !== undefined) read.set(id, { ...before, readAt: began }); // last in line, so it never starves the others
    }
  }
  return read;
}

/** Stores the pass's reads over what is stored now, in one transaction: an entry a write made meanwhile is later, and stays. `rows` are the
 * scope's after the pass; an entry none of them names, or whose task has a row of its own, goes. Whether what shows changed. */
export function mergeOutside(store: OutsideStore, read: OutsideTasks, rows: readonly SourceItem[]): boolean {
  const before = storedOutside(store);
  const ownIds = new Set(rows.map((row) => row.nodeId));
  const named = new Set(rows.flatMap((row) => dependenciesAt(row.data.dependencies).flatMap((d) => [d.taskId, d.dependsOn])));
  const fresh = [...read].filter(([id, entry]) => entry.readAt >= (before.get(id)?.readAt ?? ''));
  return write(store, before, new Map([...before, ...fresh].filter(([id]) => named.has(id) && !ownIds.has(id))));
}
