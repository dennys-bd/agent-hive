import type { LinkType, Relation, RelationChange } from '../../types.js';

export interface RelationGroup { phrase: string; relations: Relation[] }
/** The relations under each phrase as the site names it (#829), in the order of each phrase's first relation. No phrase or type is written
 * here, so a custom type groups with no change. Two identical links (made in Jira) show once: one × removes both, as the route deletes every
 * match, and their rows would share a key. */
export function groupByPhrase(relations: readonly Relation[]): RelationGroup[] {
  const keyOf = (r: Relation): string => `${r.type}:${r.direction}:${r.id}`;
  const unique = relations.filter((r, i) => relations.findIndex((o) => keyOf(o) === keyOf(r)) === i);
  return [...new Set(unique.map((r) => r.phrase))].map((phrase) => ({ phrase, relations: unique.filter((r) => r.phrase === phrase) }));
}

export interface RelationChoice { type: string; direction: RelationChange['direction']; phrase: string }
/** The add row's choices (#829): each type once per direction by its phrase, outward first. A type whose two phrases read the same (Relates)
 * is offered once, outward: both choices would read alike on the item. */
export function relationChoices(types: readonly LinkType[]): RelationChoice[] {
  return types.flatMap((type): RelationChoice[] => [
    { type: type.name, direction: 'outward', phrase: type.outward },
    ...(type.inward === type.outward ? [] : [{ type: type.name, direction: 'inward' as const, phrase: type.inward }]),
  ]);
}

/** The type of a ClickUp link (#1257), as the adapter's LINKED: the UI imports no source adapter. */
export const LINKED_TYPE = 'linked';
/** The one choice of a source whose relations are links only (#1257): a link has no direction. */
export const linkedChoice = (phrase: string): RelationChoice => ({ type: LINKED_TYPE, direction: 'outward', phrase });
