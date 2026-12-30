// The previews' folded headings, at module level: a pane unmounts when another activity shows, and its folds last while its tab is open.
// Dropped by the tab's close (dropBuffer) and with a deleted activity.
import * as models from '@/lib/editor-models';
import { renamedPath } from '@/lib/file-tree';

interface FileFolds { activityId: string; path: string; ids: ReadonlySet<string> }

const NONE: ReadonlySet<string> = new Set(); // one value: useSyncExternalStore compares it by identity
let files: ReadonlyMap<string, FileFolds> = new Map();
const listeners = new Set<() => void>();
const keyOf = (activityId: string, path: string): string => `${activityId}:${path}`;

function replaceAll(entries: readonly FileFolds[]): void {
  files = new Map(entries.map((entry) => [keyOf(entry.activityId, entry.path), entry]));
  for (const listener of listeners) listener();
}
function setIds(activityId: string, path: string, ids: ReadonlySet<string>): void {
  const others = [...files.values()].filter((entry) => entry.activityId !== activityId || entry.path !== path);
  replaceAll(ids.size === 0 ? others : [...others, { activityId, path, ids }]);
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The ids of a file's folded headings, as its rendered document has them. */
export const foldsOf = (activityId: string, path: string): ReadonlySet<string> => files.get(keyOf(activityId, path))?.ids ?? NONE;

export const foldAll = (activityId: string, path: string, ids: readonly string[]): void => setIds(activityId, path, new Set(ids));
export const unfoldAll = (activityId: string, path: string): void => setIds(activityId, path, NONE);
export const unfold = (activityId: string, path: string, ids: readonly string[]): void =>
  setIds(activityId, path, new Set([...foldsOf(activityId, path)].filter((id) => !ids.includes(id))));
export function toggle(activityId: string, path: string, id: string): void {
  const ids = foldsOf(activityId, path);
  if (ids.has(id)) unfold(activityId, path, [id]);
  else foldAll(activityId, path, [...ids, id]);
}

/** A closed tab's folds go: the file opens unfolded the next time. */
export const forget = unfoldAll;
/** Only the listed activities keep their folds: a deleted one has no tab left to close. */
export const forgetExcept = (live: ReadonlySet<string>): void => replaceAll([...files.values()].filter((entry) => live.has(entry.activityId)));

// A renamed file or folder keeps its folds, as its tab follows it (#818). Never unsubscribed: the store lives as long as the page
models.onRenamed((activityId, from, to) => replaceAll([...files.values()].map((entry) => {
  const path = entry.activityId === activityId ? renamedPath(entry.path, from, to) : undefined;
  return path === undefined ? entry : { ...entry, path };
})));
