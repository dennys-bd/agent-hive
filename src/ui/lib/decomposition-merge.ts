// The create dialog's merge (#1240): what its stage merges, in order, and where that merge is.
import { resultOf, taskOfActivity } from '../../activities.js';
import { decompositionWritten, PR_KEY, recordedIssues } from '../../decomposition.js';
import { approvalMerges, approvalPrs, approveActions, currentMerge, heldConditions, missingConditions } from '../../on-approve.js';
import { stageOf } from '../../tasks.js';
import { prNumber, prRepo } from '../../pull-requests.js';
import type { ApprovalMerge, State, Task } from '../../types.js';

/** Where the dialog's approval is: creating or not begun (idle), everything created and only the approval left (created, #1352), merging, or
 * stopped by a refusal. `merge` is the run the State holds. */
export interface DialogMerge { phase: 'idle' | 'created' | 'merging' | 'refused'; task?: Task; merge?: ApprovalMerge; isOver: boolean }

interface WriteState { isRunning: boolean; error?: string; hasCreated?: boolean }
/** The dialog's merge as the State and its own write tell it. The State says what is created, so a reload or another window shows the same step;
 * hasCreated covers the moment between the write's answer and the State that shows it. */
export function dialogMerge(state: State | undefined, activityId: string, { isRunning, error, hasCreated }: WriteState): DialogMerge {
  const approval = state?.activities.find((a) => a.id === activityId)?.approval;
  const task = state === undefined ? undefined : taskOfActivity(state, activityId);
  const merge = approval?.merge;
  const creates = state !== undefined && task !== undefined && approveActions(stageOf(state.stages, task.stage)).includes('createTasks');
  const isWritten = creates && decompositionWritten(resultOf(state, task.item.itemId));
  // created, and the approval awaits the wait's other conditions
  const isHeld = state !== undefined && task !== undefined && merge === undefined && (missingConditions(state, task).length > 0 || heldConditions(state, task).length > 0);
  const isLater = task !== undefined && !creates; // the task went on to a stage of its own
  const isOver = state !== undefined && (hasCreated === true || isWritten) && (approval === undefined || isHeld || isLater);
  const base = { ...(task === undefined ? {} : { task }), isOver };
  if (merge !== undefined) return { ...base, merge, phase: merge.state === 'refused' ? 'refused' : 'merging' };
  if (isWritten) return { ...base, phase: isRunning ? 'merging' : 'created' };
  if (isRunning || hasCreated !== true) return { ...base, phase: 'idle' };
  return { ...base, phase: error === undefined ? 'merging' : 'refused' };
}

type Delivery = { repository?: string; local?: true; onDefault?: true };
/** What the press merges once the tasks exist, in order: the decomposition's PR, when the write opens one, then the task's open PRs. Nothing in a
 * wait with conditions still to pass: there the press only creates, and the approval merges later. */
export function dialogMergeRows(state: State | undefined, task: Task | undefined, delivery: Delivery | undefined): { opens?: string; urls: string[] } | undefined {
  if (state === undefined || task === undefined || !approvalMerges(state, task) || missingConditions(state, task).length > 0) return undefined;
  const isOpened = recordedIssues(resultOf(state, task.item.itemId))[PR_KEY] !== undefined;
  const opens = isOpened || delivery === undefined || delivery.local === true || delivery.onDefault === true ? undefined : delivery.repository;
  return { ...(opens === undefined ? {} : { opens }), urls: approvalPrs(state, task).map((pr) => pr.url) };
}
/** The repositories whose remembered method the press sends. */
export const mergeRepositories = ({ opens, urls }: { opens?: string; urls: string[] }): string[] => [...(opens === undefined ? [] : [opens]), ...urls.map(prRepo)];

/** The running PR's number and place, for the dialog's line. */
export function mergePlace(merge: ApprovalMerge | undefined): { pr: string; k: number; m: number; isChecks: boolean } | undefined {
  const current = merge && currentMerge(merge);
  return current && { pr: prNumber(current.pr.url), k: current.n, m: current.m, isChecks: current.pr.state === 'checks' };
}
