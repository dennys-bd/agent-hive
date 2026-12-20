import { useEffect, useState } from 'react';
import type { TreeFiles } from '../../types';
import { getJson } from '../lib/api.js';

export type SearchFilesState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; files: TreeFiles };

/** The open activity's files for the search (#133), its nested repositories' included (#1264): read once when the search opens, never polled;
 *  a failure is the route's to log (http.error in hive.log). Undefined with no activity open, and then nothing is read. An answer after the
 *  search closed is dropped. */
export function useSearchFiles(activityId: string | undefined): SearchFilesState | undefined {
  const [state, setState] = useState<SearchFilesState>({ status: 'loading' });
  useEffect(() => {
    if (activityId === undefined) return undefined;
    let live = true;
    getJson<TreeFiles>(`/activities/${encodeURIComponent(activityId)}/tree/files`).then(
      (files) => { if (live) setState({ status: 'ready', files }); },
      (err: unknown) => { if (live) setState({ status: 'error', message: err instanceof Error ? err.message : String(err) }); },
    );
    return () => { live = false; };
  }, [activityId]);
  return activityId === undefined ? undefined : state;
}
