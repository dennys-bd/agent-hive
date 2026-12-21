import type { LinkType, Relation, RelationChange } from '../../types.js';
import { getJson, postJson } from './api.js'; // relative: the root tsc compiles this file too

/** An item's relations route (#829). */
export const relationsPath = (source: string, itemId: string): string =>
  `/sources/${encodeURIComponent(source)}/items/${encodeURIComponent(itemId)}/relations`;

/** One relation added or removed (#829), resolving to the item's relations after it. A refusal rejects with parseJson's error and the route's
 * `blockers.*` code, as editBlocker's does, so blockerErrorText reads it. */
export async function editRelation(source: string, itemId: string, change: RelationChange): Promise<Relation[]> {
  return (await postJson<{ relations: Relation[] }>(relationsPath(source, itemId), change)).relations;
}

/** What the relations section may add (#829, #1257): the site's link types less the source's blocking ones, and whether the source's relations
 * are links only (ClickUp), which offers one choice and no type menu. An answer without isLinked is a source of types. */
export interface RelationTypes { linkTypes: LinkType[]; isLinked: boolean }
export async function readRelationTypes(source: string): Promise<RelationTypes> {
  const read = await getJson<{ linkTypes: LinkType[]; isLinked?: boolean }>(`/sources/${encodeURIComponent(source)}/link-types?relations=1`);
  return { linkTypes: read.linkTypes, isLinked: read.isLinked === true };
}
