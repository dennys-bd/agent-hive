import type { Relation } from '../types.js';
import { linkedIdsAt } from './clickup-outside.js';
import { type OtherOf, refOf } from './clickup-relations.js';

// A ClickUp task's linked tasks (#1257): the relations section's one kind. A link has no direction and never blocks; the other task reads as a
// dependency's does (#1255), by its row, its outside entry, or its shown id

/** The one type a ClickUp relation has. */
export const LINKED = 'linked';
const PHRASE = 'linked to'; // the UI writes its own, in the user's language

/** A task's linked tasks as relations, in the row's order. */
export function relationsOf(linked: unknown, otherOf: OtherOf): Relation[] {
  return linkedIdsAt(linked).map((id) => ({ ...refOf(id, otherOf(id)), type: LINKED, direction: 'outward', phrase: PHRASE }));
}
