// One preview pane's folds: its file's entry of the store (preview-folds.ts).
import { useSyncExternalStore } from 'react';
import * as folds from '@/lib/preview-folds';

export interface PreviewFolds { folded: ReadonlySet<string>; toggle(id: string): void }

export function usePreviewFolds(activityId: string, path: string): PreviewFolds {
  const folded = useSyncExternalStore(folds.subscribe, () => folds.foldsOf(activityId, path));
  return { folded, toggle: (id) => folds.toggle(activityId, path, id) };
}
