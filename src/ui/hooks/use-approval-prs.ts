import { useEffect, useRef } from 'react';
import { taskOfActivity } from '../../activities';
import { approvalMerges, approvalPrs } from '../../on-approve';
import type { State } from '../../types';
import { readApprovalPrs } from '@/lib/approval-prs';

// What a read answers for: the approval, its PRs, and a refusal, after which the person looks at the PRs again. None while nothing would merge
function readKey(state: State, activity: State['activities'][number]): { id: string; turn: string; key: string } | undefined {
  const { id, approval } = activity;
  const task = approval === undefined || approval.merge?.state === 'running' ? undefined : taskOfActivity(state, id);
  if (approval === undefined || task === undefined || !approvalMerges(state, task)) return undefined;
  const urls = approvalPrs(state, task).map((pr) => pr.url);
  const turn = [id, approval.since, approval.merge?.state ?? ''].join(' ');
  return urls.length === 0 ? undefined : { id, turn, key: [turn, ...urls].join(' ') };
}

/** Reads each approval that would merge once, when it begins to await (#1240), so a press with no list on screen knows its commits. A failed read
 * says nothing: the server refuses the press, which reads again. */
export function useApprovalPrs(state: State | undefined): void {
  const read = useRef<readonly { turn: string; key: string }[]>([]);
  useEffect(() => {
    const keys = (state?.activities ?? []).flatMap((activity) => {
      const key = state && readKey(state, activity);
      return key === undefined ? [] : [key];
    });
    const before = read.current;
    read.current = keys;
    for (const { id, turn } of keys.filter(({ key }) => !before.some((b) => b.key === key))) {
      readApprovalPrs(id, before.some((b) => b.turn === turn)).catch(() => undefined); // the same approval, with other PRs: what it knew stays
    }
  }, [state]);
}
