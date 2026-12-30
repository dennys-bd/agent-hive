import { isLeaving, type SourceAction } from './types.js';

// The end's rules (#1393), shared by the reducer, the finish route and the UI's confirm. Pure, and no Node import: the page bundles it.

const isSame = (a: SourceAction, b: SourceAction): boolean => a.type === b.type && (a.type !== 'move' || (b.type === 'move' && a.column === b.column));

/** What a task writes on its source as it reaches the end: the transition's actions then the end's, an exact repeat once, and at most one
 * leaving action, last. The end's wins: after one of them the item is no longer there for the other. */
export function endActions(arrow: readonly SourceAction[] | undefined, end: readonly SourceAction[] | undefined): SourceAction[] {
  const staying = [...(arrow ?? []), ...(end ?? [])].filter((a) => !isLeaving(a));
  const leaving = end?.find(isLeaving) ?? arrow?.find(isLeaving);
  return [...staying.filter((a, i) => staying.findIndex((b) => isSame(a, b)) === i), ...(leaving === undefined ? [] : [leaving])];
}
