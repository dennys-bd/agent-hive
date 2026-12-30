// The one press of an approval (#1240): its words and what it does, by the task's approveCase, for the status box, the menus, the card, the A key
// and the search, so none says less than it does.
import { activityOf } from '../../activities';
import { approvalMerges, approvalPrs } from '../../on-approve';
import { prRepo } from '../../pull-requests';
import type { State, Task } from '../../types';
import { act } from '@/components/actions';
import { openDecomposition } from '@/hooks/use-decomposition-write';
import { t } from '@/i18n';
import { readApprovalPrs, shownHeads } from '@/lib/approval-prs';
import { isPressed, pressOnce } from '@/lib/approve-press';
import { rememberedMethods } from '@/lib/merge-method';
import { pressMerge } from '@/lib/merge-press';
import { taskRef } from '@/lib/operations-activity';
import { answerableActivity, type ApproveCase, approveCase, createsTasks } from '@/lib/task-state';

/** What the approve button says in a case: the create button's words while tasks are to be created, the merge said before the press. */
export function approveLabel(task: Task, state: State, hiveSource: boolean): string {
  const which = approveCase(task, state, hiveSource);
  if (which === 'create') return t(createsTasks(task, state, hiveSource) ? 'decomposition.createHive' : 'decomposition.create');
  if (which === 'merging') return t('approval.merge.merging');
  if (which === 'checks') return t('approval.merge.checksButton');
  return t(which === 'plain' ? 'approval.approve' : 'approval.approveMerge');
}

const OFF: readonly ApproveCase[] = ['merging', 'checks'];
/** Whether the press would do nothing now: a merge is under way. */
export const isApproveOff = (which: ApproveCase): boolean => OFF.includes(which);

/** POST …/approve, once however often it is pressed (#1352): until it is answered, another press of the same approval sends nothing. */
export function approveTask(task: Task, state: State, activityId: string): void {
  void pressOnce(activityId, () => sendApproval(task, state, activityId));
}

// With a merge, the method this viewer last picked in each repository and the commits this window read. A refused press reads them again: its toast
// says what changed, and the next press goes with what is there now
async function sendApproval(task: Task, state: State, activityId: string): Promise<void> {
  const urls = approvalMerges(state, task) ? approvalPrs(state, task).map((pr) => pr.url) : [];
  const path = `/activities/${encodeURIComponent(activityId)}/approve`;
  if (urls.length === 0) {
    await act(path);
    return;
  }
  pressMerge(activityId, { ref: taskRef(task), before: activityOf(state, task.item.itemId)?.approval?.merge });
  const answer = await act<unknown>(path, { methods: rememberedMethods(urls.map(prRepo)), heads: shownHeads(activityId, urls) });
  if (answer === undefined) readApprovalPrs(activityId).catch(() => undefined);
}

/** What pressing approve does now: approves, or opens the create dialog; undefined while the approval is not the user's to answer, is off or was
 * just pressed. */
export function approveAction(task: Task, state: State, hiveSource: boolean): (() => void) | undefined {
  const live = answerableActivity(task, state);
  const which = approveCase(task, state, hiveSource);
  if (live === undefined || isApproveOff(which) || isPressed(live.id)) return undefined;
  return which === 'create' ? () => openDecomposition(live.id, taskRef(task)) : () => approveTask(task, state, live.id);
}

/** Whether feedback can be sent now (#1240): while the approval is the user's, and not while it merges; a wait for checks takes it. */
export const takesFeedback = (task: Task, state: State): boolean => answerableActivity(task, state) !== undefined && approveCase(task, state, false) !== 'merging';
