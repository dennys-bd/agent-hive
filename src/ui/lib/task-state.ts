// The task's own status (#663): what the flow's task, the detail's status box, the home's recent rows and the Activities sidebar show. A
// session at work says what is happening now; once none works or waits, the task waits for something outside, or for the user, or for nobody
// (#1268). Derived: nothing of it is stored. Relative .js imports: node --test loads it through home.ts.
import { activityOf, prsOf } from '../../activities.js';
import { approvalMerges, approvalPrs, createsPending, currentMerge, heldConditions, isApprovalMerging } from '../../on-approve.js';
import { hasOpenPr } from '../../pull-requests.js';
import { inAction, isQueued, type WorkersState, workersOf } from '../../tasks.js';
import { TRIES_OUT, type Activity, type Task, type State, type Worker } from '../../types.js';
import { mergeWord } from './merge-words.js';
import { mostUrgent, type TaskState } from './status.js';

/** What taskState reads: the workers and activities, and the stages, which say what holds a wait (#1268) and whether the task is queued (#15).
 * Without them no task is queued and a wait names no condition. */
export type TaskStateInput = WorkersState & Partial<Pick<State, 'stages' | 'semaphores'>>;

/** Whether a run is at work (#663): working or waiting, or waiting out an API error, which still holds its run (#805). A held approval run is
 * idle until approve or feedback (#268). */
export const isLive = (status: TaskState): boolean => status === 'working' || status === 'waiting' || status === 'backoff';

/** When the Hive retries the task's run that waits out an API error (#805); undefined with none. */
export const backoffUntil = (task: Task, state: WorkersState): string | undefined =>
  workersOf(state, task).find((worker) => worker.status === 'backoff')?.backoff?.until;

/** The pty a worker runs in: a captured session runs in its terminal's pty (#696). */
const ptyOf = (worker: Worker): string => worker.terminalId ?? worker.id;

/** Where one of the task's runs stands in a Command Semaphore's line (#805); a turn beats a place, else the lowest place; undefined with none. */
export interface SemaphoreWait { semaphore: string; ptyId: string; place: number; turnUntil?: string }
export function semaphoreWait(task: Task, state: TaskStateInput): SemaphoreWait | undefined {
  const ptys = new Set(workersOf(state, task).map(ptyOf));
  const waits = Object.entries(state.semaphores ?? {}).flatMap(([semaphore, { line }]) =>
    line.filter((waiter) => ptys.has(waiter.ptyId)).map((waiter): SemaphoreWait => ({ semaphore, ...waiter })));
  const rank = (wait: SemaphoreWait): number => (wait.turnUntil === undefined ? wait.place : -1);
  return waits.reduce<SemaphoreWait | undefined>((best, wait) => (best === undefined || rank(wait) < rank(best) ? wait : best), undefined);
}

/** The task's status (#663, #1268), the first that holds: the most urgent of its sessions at work; external while its approval merges, or while
 * something outside holds its wait, an approval pending or not; approval once only the user is missing; external in any other wait; working
 * while a commands or an evaluate stage is in flight (#15); new with no live activity (#727); else empty. An open PR decides no status
 * (isPrOpen): it only keeps a task whose activity was deleted under it from reading new. */
export function taskState(task: Task, state: TaskStateInput): TaskState {
  const lined = new Set(Object.values(state.semaphores ?? {}).flatMap(({ line }) => line.map((waiter) => waiter.ptyId)));
  // #805: a run in a semaphore's line is not moving, so it reads backoff; a question to the user still outranks it (RANK)
  const live = mostUrgent(workersOf(state, task).filter((worker) => isLive(worker.status))
    .map((worker) => (lined.has(ptyOf(worker)) && worker.status === 'working' ? { ...worker, status: 'backoff' as const } : worker)));
  if (live !== 'empty') return live;
  const activity = activityOf(state, task.item.itemId);
  if (isApprovalMerging(activity)) return 'external'; // the merge is the host's
  if (heldConditions({ ...state, stages: state.stages ?? [] }, task).length > 0) return 'external';
  if (activity?.approval !== undefined) return 'approval';
  if (activity?.wait !== undefined) return 'external'; // its stage is gone, or every condition passed and the stage is not left yet
  if (inAction(activity)) return 'working';
  return activity === undefined && !hasOpenPr(prsOf(state, task.item.itemId)) ? 'new' : 'empty';
}

/** Whether all there is to say of the task is its open PR (#1268): words only, never a status. Not on one queued to run, which waits for its
 * turn (#15). */
export const isPrOpen = (task: Task, state: TaskStateInput): boolean =>
  taskState(task, state) === 'empty' && hasOpenPr(prsOf(state, task.item.itemId)) && !isQueued(task, state.stages ?? [], state);

/** The task's live activity while its approval is the user's to answer (#829, #1268): the task reads approval, so no session of it is live and
 * nothing outside holds its wait; or the approval is merging, and the doors say how far it is. Every door to aprovar and enviar feedback…
 * reads this one rule (the status box, both menus, the A and F keys, the search, the feedback dialog and the flow's button), so none is left open. */
export function answerableActivity(task: Task, state: TaskStateInput): Activity | undefined {
  const live = activityOf(state, task.item.itemId);
  if (live?.approval === undefined) return undefined;
  const status = taskState(task, state);
  return status === 'approval' || (status === 'external' && isApprovalMerging(live)) ? live : undefined;
}

type ApproveState = Pick<State, 'stages' | 'activities' | 'activityRecords' | 'syncs'>;

/** What approving the task does now (#1240): plain ends the stage; merge merges its open PRs first; create opens the create dialog; merging and
 * checks, a run under way; refused, one that stopped and goes on with the next press. A wait something outside holds never gets here (#1268). */
export type ApproveCase = 'plain' | 'merge' | 'create' | 'merging' | 'checks' | 'refused';
export function approveCase(task: Task, state: ApproveState, hiveSource: boolean): ApproveCase {
  const merge = activityOf(state, task.item.itemId)?.approval?.merge;
  if (merge?.state === 'running') return currentMerge(merge)?.pr.state === 'checks' ? 'checks' : 'merging';
  if (createsIssues(task, state, hiveSource)) return 'create';
  if (!approvalMerges(state, task) || approvalPrs(state, task).length === 0) return 'plain';
  return merge === undefined ? 'merge' : 'refused';
}

/** Whether the task's approval goes through the create button (#865, #1240): its stage creates tasks, its decomposition is not written yet, and
 * there is somewhere to write it, a source or the hive (#784, decision 1), as the approve route's guard reads it. */
export const createsIssues = (task: Task, state: ApproveState, hiveSource: boolean): boolean =>
  (hiveSource || Object.keys(state.syncs).length > 0) && createsPending(state, task);

/** Whether that button reads criar tarefas (#784, decision 3): the dialog will offer the hive first, by the rule of its preselection, a hive
 * goal or no source to write to. */
export const createsTasks = (task: Task, state: ApproveState, hiveSource: boolean): boolean =>
  hiveSource && createsIssues(task, state, hiveSource) && (task.item.source === undefined || Object.keys(state.syncs).length === 0);

/** Whether the task stopped out of tries (#913): its live activity halted with TRIES_OUT. The card and the node read it as destructive. */
export const isExhausted = (task: Task, state: Pick<State, 'activities' | 'activityRecords'>): boolean =>
  activityOf(state, task.item.itemId)?.error?.startsWith(TRIES_OUT) ?? false;

/** The status word of a task whose approval merges or waits for checks (#1240); undefined otherwise, a refusal included, which is the user's again. */
export function runningWord(task: Task, state: TaskStateInput): string | undefined {
  const merge = answerableActivity(task, state)?.approval?.merge;
  return merge?.state === 'running' ? mergeWord(merge) : undefined;
}
