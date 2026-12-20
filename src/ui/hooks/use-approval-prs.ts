import { useEffect, useRef } from 'react';
import { taskOfActivity } from '../../activities';
import { approvalMerges, approvalPrs } from '../../on-approve';
import type { State } from '../../types';
import { readApprovalPrs } from '@/lib/approval-prs';

// What a read answers for: the approval, its PRs, and a refusal, after which the person looks at the PRs again. None while nothing would merge
function readKey(state: State, activity: State['activities'][number]): string | undefined {
  const { id, approval } = activity;
  const task = approval === undefined || approval.merge?.state === 'running' ? undefined : taskOfActivity(state, id);
  if (approval === undefined || task === undefined || !approvalMerges(state, task)) return undefined;
  const urls = approvalPrs(state, task).map((pr) => pr.url);
  return urls.length === 0 ? undefined : [id, approval.since, approval.merge?.state ?? '', ...urls].join(' ');
}

/** Reads each approval that would merge once, when it begins to await (#1240), so a press with no list on screen knows its commits. A failed read
 * says nothing: the server refuses the press, which reads again. */
export function useApprovalPrs(state: State | undefined): void {
  const read = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const keys = (state?.activities ?? []).flatMap((activity) => {
      const key = state && readKey(state, activity);
      return key === undefined ? [] : [{ id: activity.id, key }];
    });
    const fresh = keys.filter(({ key }) => !read.current.has(key));
    read.current = new Set(keys.map(({ key }) => key));
    for (const { id } of fresh) readApprovalPrs(id).catch(() => undefined);
  }, [state]);
}
