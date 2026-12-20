import { useEffect, useState } from 'react';
import type { MergeMethod } from '../../types';
import { getJson } from '@/lib/api';
import { pickMethod } from '@/lib/merge-method';

/** The method each of `urls` would merge with (#1240), read from the approval's own list; undefined asks nothing. A failed read leaves the rows
 * with no method and says nothing: the press reads every PR again and answers its failure. */
export function useApprovalMethods(activityId: string, urls: readonly string[] | undefined): Readonly<Record<string, MergeMethod>> {
  const [methods, setMethods] = useState<Readonly<Record<string, MergeMethod>>>({});
  const key = urls?.join(' ') ?? ''; // a new PR, or one merged by hand, reads again
  useEffect(() => {
    if (key === '') return;
    let isCurrent = true;
    void getJson<{ prs: { url: string; methods: MergeMethod[] }[] }>(`/activities/${encodeURIComponent(activityId)}/approval/merge`).then(({ prs }) => {
      if (isCurrent) setMethods(Object.fromEntries(prs.flatMap(({ url, methods: allowed }) => { const method = pickMethod(url, allowed); return method === undefined ? [] : [[url, method]]; })));
    }, () => undefined);
    return () => { isCurrent = false; };
  }, [activityId, key]);
  return methods;
}
