import { useEffect } from 'react';
import { taskOfActivity } from '../../activities';
import type { State } from '../../types';
import { t } from '@/i18n';
import { useApprovalPrs } from '@/hooks/use-approval-prs';
import { forgetMerge, type MergePress, pressedMerges, pressMerge } from '@/lib/merge-press';
import { refusalWords, type RefusalWords } from '@/lib/merge-words';
import { toast } from '@/lib/toast';

/** Marks the elements that already say how an activity's approval merges: its status box's list and the create dialog. */
export const approvalMark = (activityId: string): { 'data-approval': string } => ({ 'data-approval': activityId });
const isOnScreen = (activityId: string): boolean => [...document.querySelectorAll('[data-approval]')].some((el) => el.getAttribute('data-approval') === activityId);

const CREATED = { issues: 'approval.toast.issues', tasks: 'approval.toast.tasks' } as const;
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function tell(taskId: string, words: RefusalWords, { ref, created }: MergePress, openTask?: (taskId: string) => void): void {
  toast.error(t('approval.toast.title', { pr: words.pr }), {
    description: [`${capital(words.reason)}.`, ...(created === undefined ? [] : [t(CREATED[created], { ref })]), capital(words.recovery)].join(' '),
    ...(openTask === undefined ? {} : { action: { label: t('approval.toast.open'), onClick: () => openTask(taskId) } }),
  });
}

/** Tells, in the window that pressed (#1240), that an approval's merge was refused, unless its status box or dialog says it on screen. `openTask`
 * is absent in a detached window, which shows one activity and has nowhere to go. */
export function MergeToastHost({ state, openTask }: { state: State | undefined; openTask?(taskId: string): void }) {
  useApprovalPrs(state); // each window that can press has this host
  useEffect(() => {
    if (state === undefined) return;
    for (const [activityId, press] of pressedMerges()) {
      const activity = state.activities.find((a) => a.id === activityId);
      const merge = activity?.approval?.merge;
      if (activity?.approval === undefined) forgetMerge(activityId); // moved on, or gone
      if (merge?.state === 'running' && press.before !== undefined) pressMerge(activityId, { ...press, before: undefined }); // its own run: any refusal from here is its answer
      const words = refusalWords(merge);
      // the refusal the press found is the last run's: this one's comes after the State shows it running
      const task = taskOfActivity(state, activityId);
      if (task === undefined || words === undefined || JSON.stringify(merge) === JSON.stringify(press.before)) continue;
      forgetMerge(activityId);
      if (!isOnScreen(activityId)) tell(task.item.itemId, words, press, openTask);
    }
  }, [state, openTask]);
  return null;
}
