import { BadRelationTypeError, RelationRereadError, SelfBlockerError } from '../blocker-errors.js';
import type { Relation, RelationChange, RelationWrite } from '../types.js';
import { linkedIdsOf } from './clickup-item.js';
import { linkedIdsAt } from './clickup-outside.js';
import { deleteLink, postLink, readTask } from './clickup-queries.js';
import {
  errorMessage, findOther, keepRow, type Live, namedOf, nameOf, type OtherOf, othersOf, readOwn, refOf, type RelationsContext, rereadOther,
} from './clickup-relations.js';

// A ClickUp task's linked tasks (#1257): the relations section's one kind. A link has no direction and never blocks; the other task reads as a
// dependency's does (#1255), by its row, its outside entry, or its shown id

/** The one type a ClickUp relation has. */
export const LINKED = 'linked';
const PHRASE = 'linked to'; // the UI writes its own, in the user's language
const NOT_A_LINK = 'no relation of a ClickUp source, whose one relation is "linked"';

/** A task's linked tasks as relations, in the row's order. */
export function relationsOf(linked: unknown, otherOf: OtherOf): Relation[] {
  return linkedIdsAt(linked).map((id) => ({ ...refOf(id, otherOf(id)), type: LINKED, direction: 'outward', phrase: PHRASE }));
}

const knownOf = (ctx: RelationsContext, linked: readonly string[], live: Live): OtherOf => {
  const stored = othersOf(ctx.store, linked);
  return (id) => live.get(id) ?? stored(id);
};

// The write has landed, so any failure says so, with the relations read so far. Both tasks are read again whatever date_updated says: the other
// task's row holds the link too
async function reread(ctx: RelationsContext, own: string, other: string, live: Live): Promise<RelationWrite> {
  let relations: Relation[] | undefined;
  try {
    const task = await readTask(ctx.call, own);
    const isOwn = keepRow(ctx.store, own, task);
    const linked = linkedIdsOf(own, task);
    relations = relationsOf(linked, knownOf(ctx, linked, live));
    const otherOf = knownOf(ctx, linked, new Map([[other, await rereadOther(ctx, other)]]));
    const entry = isOwn ? ctx.entryOf(task, otherOf) : undefined;
    return { relations: relationsOf(linked, otherOf), ...(entry === undefined ? {} : { entry }) };
  } catch (err) {
    throw new RelationRereadError(errorMessage(err), undefined, relations);
  }
}

/** One link added or removed on a ClickUp task (#1257), under the contract of #829's setRelation: a type other than LINKED is refused before any
 * call, and a link already as asked sends nothing and answers the relations read, so a double click is harmless. */
export async function setRelation(ctx: RelationsContext, itemId: string, change: RelationChange): Promise<RelationWrite> {
  if (change.type !== LINKED) throw new BadRelationTypeError(change.type, NOT_A_LINK);
  const name = nameOf(ctx, change.ref);
  const task = await readOwn(ctx, itemId);
  const own = namedOf(task);
  keepRow(ctx.store, own.id, task); // as relate does: what ClickUp has beats the row, before the lookup
  const linked = linkedIdsOf(own.id, task);
  const { id: other, live } = await findOther(ctx, own, change.action === 'remove' ? linked : [], change.ref, name);
  if (other === own.id) throw new SelfBlockerError();
  if (linked.includes(other) === (change.action === 'add')) return { relations: relationsOf(linked, knownOf(ctx, linked, live)) };
  await (change.action === 'add' ? postLink : deleteLink)(ctx.call, own.id, other);
  return reread(ctx, own.id, other, live);
}
