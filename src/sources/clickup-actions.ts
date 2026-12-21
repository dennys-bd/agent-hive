import type { ReadModel } from '../read-model/db.js';
import { isNotFound } from './clickup-fetch.js';
import { type OutsideTask, outsideOf, putOutside, shownId } from './clickup-outside.js';
import { type ClickupCall, type ClickupTask, idPart, readTask, recordOf, textOf } from './clickup-queries.js';
import { readListStatuses } from './clickup-structure.js';

// The writes of a ClickUp source's actions (#1250), one module per capability as the adapter's design asks: clickup.ts only composes them.
/** What an action runs on: the call and the rows of its source, which absent (headless) leaves nothing to drop. */
export interface ActionContext { call: ClickupCall; db?: Pick<ReadModel, 'items' | 'scope' | 'setScope' | 'transaction'>; source: string; scope: string }

const keyOf = ({ db, source }: ActionContext, id: string): string => db?.items.items(source, [id])[0]?.item.key ?? `CU-${id}`;

// ClickUp deletes a task's children with it, so their rows go too, at any depth: the stored ones carry their parent's id
function withDescendants({ db, source, scope }: ActionContext, id: string): string[] {
  if (db === undefined) return [id];
  const stored = db.items.items(source, [...db.items.listing(source, scope), ...db.items.unlisted(source, scope)]).map((s) => s.item);
  const gone = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const { nodeId, parentId } of stored) {
      if (parentId === null || !gone.has(parentId) || gone.has(nodeId)) continue;
      gone.add(nodeId);
      grew = true;
    }
  }
  return [...gone];
}

/** Moves the task to the closed status of the List it lives in, which only a live read of the task tells. */
export async function close(ctx: ActionContext, id: string, setColumn: (column: string) => Promise<void>): Promise<void> {
  const listId = textOf(recordOf((await readTask(ctx.call, id)).list)?.id);
  const closed = listId === undefined ? undefined : (await readListStatuses(ctx.call, listId)).find((s) => s.type === 'closed');
  if (closed === undefined) throw new Error(`${keyOf(ctx, id)}: its ClickUp list has no closed status`);
  await setColumn(closed.name);
}

/** Deletes or archives the task, and takes its rows off the read model at once: neither shows in the next sync, so it would be listed again.
 * A task ClickUp no longer has is already off it: its rows go, else the action would fail on every try. */
export async function leave(ctx: ActionContext, id: string, type: 'delete' | 'archive'): Promise<void> {
  const readAt = new Date().toISOString(); // before the read, as the sync's: what a write stores meanwhile is later
  let read: ClickupTask;
  try {
    read = await readTask(ctx.call, id);
  } catch (err) {
    if (!isNotFound(err)) throw err;
    return drop(ctx, withDescendants(ctx, id), readAt); // a 404 is a deletion, which took the children with it
  }
  const path = `/v2/task/${idPart(id)}`;
  if (type === 'delete') {
    await ctx.call(path, { method: 'DELETE' });
    return drop(ctx, withDescendants(ctx, id), readAt);
  }
  await ctx.call(path, { method: 'PUT', body: JSON.stringify({ archived: true }) }); // its children still answer the scope query, so they stay
  dropArchived(ctx, id, read, readAt);
}

// A dropped task leaves its waiters with nothing to read, and they would hold again until a full pass (#1255): it is kept as done in the
// outside store, as the sync's removal of an archived one does
function drop(ctx: ActionContext, ids: string[], readAt: string): void {
  const { db, source, scope } = ctx;
  if (db === undefined) return;
  const stored = new Map(db.items.items(source, ids).map((s) => [s.item.nodeId, s.item]));
  db.transaction(() => { // one write, so a waiter never finds the task with neither a row nor an entry
    db.items.removeItems(source, ids);
    for (const id of ids) {
      const row = stored.get(id);
      const entry: OutsideTask = { key: row?.key ?? shownId(id), title: textOf(row?.data.title) ?? '', isDone: true, isGone: true, updatedAt: '', readAt };
      putOutside({ db, source, scope }, id, entry);
    }
  });
}

function dropArchived(ctx: ActionContext, id: string, read: ClickupTask, readAt: string): void {
  const { db, source, scope } = ctx;
  if (db === undefined) return;
  db.transaction(() => {
    db.items.removeItems(source, [id]);
    putOutside({ db, source, scope }, id, outsideOf(id, { ...read, archived: true }, readAt));
  });
}
