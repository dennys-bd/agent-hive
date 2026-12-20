// The one press of an approval (#1240): its words and what it does, by the task's approveCase, for the status box, the menus, the card, the A key
// and the search, so none says less than it does.
import { activityOf } from '../../activities';
import { approvalMerges, approvalPrs, pendingConditions } from '../../on-approve';
import { prRepo } from '../../pull-requests';
import type { State, Task } from '../../types';
import { act } from '@/components/actions';
import { openDecomposition } from '@/hooks/use-decomposition-write';
import { t } from '@/i18n';
import { readApprovalPrs, shownHeads } from '@/lib/approval-prs';
import { rememberedMethods } from '@/lib/merge-method';
import { pressMerge } from '@/lib/merge-press';
import { taskRef } from '@/lib/operations-activity';
import { listOf } from '@/lib/settings-languages';
import { answerableActivity, type ApproveCase, approveCase, createsTasks } from '@/lib/task-state';

/** What the approve button says in a case: the create button's words while tasks are to be created, the merge said before the press. */
export function approveLabel(task: Task, state: State, hiveSource: boolean): string {
  const which = approveCase(task, state, hiveSource);
  if (which === 'create') return t(createsTasks(task, state, hiveSource) ? 'decomposition.createHive' : 'decomposition.create');
  if (which === 'merging') return t('approval.merge.merging');
  if (which === 'checks') return t('approval.merge.checksButton');
  return t(which === 'plain' ? 'approval.approve' : 'approval.approveMerge');
}

const OFF: readonly ApproveCase[] = ['blocked', 'merging', 'checks'];
/** Whether the press would do nothing now: a wait's conditions still to pass, or a merge under way. */
export const isApproveOff = (which: ApproveCase): boolean => OFF.includes(which);

/** Why a blocked approval is off: the wait's conditions still to pass; none in any other case. */
export function approveReason(task: Task, state: State): string | undefined {
  const pending = pendingConditions(state, task);
  return pending.length === 0 ? undefined : t('approval.stillToPass', { conditions: listOf(pending.map((c) => t(`wait.cond.${c}`)), t('settings.formatters.and')) });
}

/** POST …/approve: with a merge, the method this viewer last picked in each repository and the commits this window read. A refused press reads them
 * again: its toast says what changed, and the next press goes with what is there now. */
export function approveTask(task: Task, state: State, activityId: string): void {
  const urls = approvalMerges(state, task) ? approvalPrs(state, task).map((pr) => pr.url) : [];
  const path = `/activities/${encodeURIComponent(activityId)}/approve`;
  if (urls.length === 0) return void act(path);
  pressMerge(activityId, { ref: taskRef(task), before: activityOf(state, task.item.itemId)?.approval?.merge });
  void act<unknown>(path, { methods: rememberedMethods(urls.map(prRepo)), heads: shownHeads(activityId, urls) }).then((answer) => {
    if (answer === undefined) readApprovalPrs(activityId).catch(() => undefined);
  });
}

/** What pressing approve does now: approves, or opens the create dialog; undefined while the approval is not the user's to answer or is off. */
export function approveAction(task: Task, state: State, hiveSource: boolean): (() => void) | undefined {
  const live = answerableActivity(task, state);
  const which = approveCase(task, state, hiveSource);
  if (live === undefined || isApproveOff(which)) return undefined;
  return which === 'create' ? () => openDecomposition(live.id, taskRef(task)) : () => approveTask(task, state, live.id);
}

/** Whether feedback can be sent now (#1240): while the approval is the user's, and not while it merges; a wait for checks takes it. */
export const takesFeedback = (task: Task, state: State): boolean => answerableActivity(task, state) !== undefined && approveCase(task, state, false) !== 'merging';
