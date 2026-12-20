import { activityOf, prsOf, resultOf } from './activities.js';
import { decompositionPending, PR_KEY, recordedIssues } from './decomposition.js';
import { openPrs, prGroups, prNumber } from './pull-requests.js';
import { checksApproval } from './stage-agent.js';
import { stageOf } from './tasks.js';
import type { Activity, ApprovalMerge, ApprovalMergePr, ApproveAction, Stage, State, Task, TaskPr, WaitCondition } from './types.js';

// What approving a task does in its stage (#1240): the stage's onApprove read against the task. Pure and free of node modules, since the page
// reads it too. Whether there is somewhere to write a decomposition is the config's, so server-approval.ts and task-state.ts add it.

type Work = Pick<State, 'stages' | 'activities' | 'activityRecords'>;

/** The stage's approve actions (#1240); none on a stage that asks for no approval. */
export const approveActions = (stage: Pick<Stage, 'action' | 'conditions' | 'approval' | 'onApprove'> | undefined): readonly ApproveAction[] =>
  (stage !== undefined && (stage.approval === true || checksApproval(stage)) ? stage.onApprove ?? [] : []);

const has = (state: Pick<State, 'stages'>, task: Task, action: ApproveAction): boolean => approveActions(stageOf(state.stages, task.stage)).includes(action);

/** Whether the task's stage creates tasks on approval and its decomposition is not written yet (#1240). */
export const createsPending = (state: Work, task: Task): boolean => has(state, task, 'createTasks') && decompositionPending(resultOf(state, task.item.itemId));

/** Whether approving the task's stage merges its PRs (#1240). */
export const approvalMerges = (state: Pick<State, 'stages'>, task: Task): boolean => has(state, task, 'merge');

/** The open PRs in the order an approval merges them (#1240): `first`, then each repository's in prGroups' order, a stack from its base up. */
export function mergeOrder(prs: TaskPr[], first?: string): TaskPr[] {
  const open = openPrs(prGroups(prs).flatMap((group) => group.lines.map((line) => line.pr)));
  return [...open.filter((pr) => pr.url === first), ...open.filter((pr) => pr.url !== first)];
}

/** The task's open PRs in merge order, the decomposition's first (#1240). */
// ponytail: the result records the decomposition's PR by number alone, so another repository's PR of that number could go first; record its link if that ever matters
export function approvalPrs(state: Pick<State, 'activityRecords'>, task: Task): TaskPr[] {
  const prs = prsOf(state, task.item.itemId);
  const recorded = recordedIssues(resultOf(state, task.item.itemId))[PR_KEY];
  return mergeOrder(prs, recorded === undefined ? undefined : prs.find((pr) => prNumber(pr.url) === String(recorded))?.url);
}

/** The wait's conditions an approval that merges still needs (#1240): every one but the approval itself and the merge it makes; none on any other
 * stage. With a PR to merge they hold it: pendingConditions. */
export function missingConditions(state: Work, task: Task): WaitCondition[] {
  const stage = stageOf(state.stages, task.stage);
  const wait = activityOf(state, task.item.itemId)?.wait;
  if (wait === undefined || stage?.action !== 'wait' || !approvalMerges(state, task)) return [];
  return (stage.conditions ?? []).filter((c) => c !== 'approval' && c !== 'merge' && !wait.passed.includes(c));
}

/** Those conditions while a PR is open (#1240): what keeps the approval from merging now. */
export const pendingConditions = (state: Work, task: Task): WaitCondition[] => (approvalPrs(state, task).length === 0 ? [] : missingConditions(state, task));

/** What outside the user holds the task's wait (#1268): the stage's conditions, in its order, but the approval, the passed ones and a merge the
 * approval itself makes. None outside a wait, and none while tasks are still to be created: their PR only opens with that write. */
export function heldConditions(state: Work, task: Task): WaitCondition[] {
  const stage = stageOf(state.stages, task.stage);
  const wait = activityOf(state, task.item.itemId)?.wait;
  if (wait === undefined || stage?.action !== 'wait' || createsPending(state, task)) return [];
  const merges = approvalMerges(state, task);
  return (stage.conditions ?? []).filter((c) => c !== 'approval' && !wait.passed.includes(c) && !(c === 'merge' && merges));
}

/** What every route answers while an approval merges (#1240). */
export const MERGING_MESSAGE = 'a aprovação está mergeando os PRs da tarefa';

type Merging = Pick<Activity, 'approval'> | undefined;

/** Whether the activity's approval is merging (#1240): between its press and its end, a wait for checks included. */
export const isApprovalMerging = (activity: Merging): boolean => activity?.approval?.merge?.state === 'running';

/** Whether that merge runs without waiting for checks (#1289): a PR still queued counts, so it holds from the press on and between two PRs. */
export const isMergeUnderway = (activity: Merging): boolean => {
  const merge = activity?.approval?.merge;
  return merge?.state === 'running' && currentMerge(merge)?.pr.state !== 'checks';
};

/** Whether something outside the user still holds the task's approval (#1268): it takes no answer yet. One already merging was answered, and its
 * feedback withdraws it, so a CI taken back under the merge holds nothing. */
export const isApprovalHeld = (state: Work, task: Task): boolean =>
  !isApprovalMerging(activityOf(state, task.item.itemId)) && heldConditions(state, task).length > 0;

/** Whether the host is taking a merge of it right now (#1240): the one moment its feedback must not answer. */
export const isMergingNow = (activity: Merging): boolean =>
  isApprovalMerging(activity) && activity?.approval?.merge?.prs.some((pr) => pr.state === 'merging') === true;

/** Whether the task's approval is merging that PR (#1240), so nothing else merges it meanwhile. */
export const mergesPr = (activity: Merging, url: string): boolean =>
  isApprovalMerging(activity) && activity?.approval?.merge?.prs.some((pr) => pr.url === url && pr.state !== 'merged') === true;

/** The PR a run is on (#1240): the first not merged yet, with its place in the list; none once every one is. */
export function currentMerge({ prs }: ApprovalMerge): { pr: ApprovalMergePr; n: number; m: number } | undefined {
  const at = prs.findIndex((pr) => pr.state !== 'merged');
  return at < 0 ? undefined : { pr: prs[at], n: at + 1, m: prs.length };
}
