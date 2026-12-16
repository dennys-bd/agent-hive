import { activityOf, recordsOf, taskOfActivity, withActivity } from './activities.js';
import { askHandoff, needsHandoff } from './handoff.js';
import { isDelivered } from './pull-requests.js';
import { withResult } from './record-kit.js';
import { ensureActivity, none, type Reduced, sourceWrites, stoppedWork, withTask } from './reducer-kit.js';
import { onSource, sourceOf, stageOf, taskId } from './tasks.js';
import { advance, type EndOf } from './transit.js';
import { exitOf, transitionByKey } from './transitions.js';
import { NO_TRANSITION, WAIT_CONDITIONS, type Activity, type Effect, type Stage, type StageCi, type StageWait, type State, type Task, type Trigger, type WaitCondition } from './types.js';

// A wait stage (#1181), beside stage-ci.ts and out of orchestrator.ts, which is over 800 lines. Pure: every function returns new objects. Every
// condition reports through settle and nothing else ends a wait, so the conditions later nodes add only need their own reader.

/** A condition's negative outcome, or passed, as settle fires it: its trigger, the try's cause, the user's feedback, what goes on the record, and
 * (#1183) the error the task stops with when no transition takes it, in place of NO_TRANSITION's. */
export interface WaitFailure { trigger: Trigger; cause?: string; feedback?: string; record?: Record<string, unknown>; error?: string }
export type WaitOutcome = 'passed' | 'pending' | WaitFailure;
/** The user's answer to a wait's pending approval. */
export type WaitAnswer = { kind: 'approve' } | { kind: 'feedback'; text: string };

/** The conditions a stage checks; none on a stage that is no wait. */
export const conditionsOf = (stage: Pick<Stage, 'conditions'> | undefined): readonly WaitCondition[] => stage?.conditions ?? [];

const inOrder = (passed: readonly WaitCondition[]): WaitCondition[] => WAIT_CONDITIONS.filter((c) => passed.includes(c));
/** The activity with no handoff pending (#1191): what a run or a wait that starts over leaves behind. */
export const withoutPendingHandoff = ({ handoffPending: _pending, handoffFeedback: _feedback, ...rest }: Activity): Activity => rest;
const withoutApproval = ({ approval: _approval, ...rest }: Activity): Activity => rest;
/** A CI read just started (#834, #1183): its clock at `since`, no head re-run yet. */
const freshCi = (stage: string, since: string): StageCi => ({ stage, since, reran: [] });
// the activity with the wait gone: its approval and its CI (#1183), which only the wait held, go with it
const ended = (activity: Activity): Activity => {
  const { wait: _wait, ci: _ci, ...rest } = withoutApproval(activity);
  return rest;
};

/** A wait stage starts on the task (#1181): its onStart list written in order, the wait on the activity, born for it when it has none, its last
 * stop and error cleared, a handoff left unwritten dropped (#1191), the approval pending from now when the stage checks it, and its PRs read at once when it checks ci (#1183) or reviews (#1184). No worker,
 * no worktree: nothing runs here. */
export function startWait(given: State, task: Task): Reduced {
  const stage = stageOf(given.stages, task.stage);
  const born = ensureActivity(given, task);
  if (!born || stage?.action !== 'wait') return none(given); // dueActions and start only pass a task with a workspace
  const written = sourceWrites(task, onSource(stage.onStart, sourceOf(task)));
  const { stopped: _stopped, stoppedAt: _stoppedAt, error: _error, approval: _approval, ci: _ci, handover: _handover, ...unstopped } = withoutPendingHandoff(born.activity);
  const since = new Date().toISOString();
  const approval = conditionsOf(stage).includes('approval') ? { approval: { since } } : {};
  const hasCi = conditionsOf(stage).includes('ci');
  const waiting: Activity = { ...unstopped, ...approval, ...(hasCi ? { ci: freshCi(stage.name, since) } : {}), wait: { stage: stage.name, since, passed: [] } };
  const isRead = hasCi || conditionsOf(stage).includes('reviews');
  const effects: Effect[] = [...written.effects, ...(isRead ? [{ type: 'ciRead' as const, activityId: waiting.id }] : [])];
  return { state: withActivity(withTask(born.state, written.task), waiting), effects };
}

export interface Wait { activity: Activity & { wait: StageWait }; task: Task }

/** The wait `activityId` holds, with its task; undefined during a Quit, for an activity holding none, and once the task left. */
export function waitOf(state: State, activityId: string): Wait | undefined {
  if (state.cleanStop) return undefined;
  const activity = state.activities.find((a) => a.id === activityId);
  const task = activity && taskOfActivity(state, activity.id);
  return activity?.wait && task ? { activity: { ...activity, wait: activity.wait }, task } : undefined;
}

// #1191: the outcomes the next stage's handoff comes before: the work moves on as reviewed. A failure (ciFailed, changesRequested) goes straight back
const HANDOFF_TRIGGERS: readonly Trigger[] = ['passed', 'merged', 'feedback'];

// The wait's end: the record written when the outcome carries one, then the trigger through advance, which stops the task in its stage with
// NO_TRANSITION when no transition takes it, or with the outcome's own error (#1183: the failed checks' names). A handoff the destination asks for
// comes first (#1191): the task stays in the wait stage, with no wait, until the reviewed session wrote it
function fire(state: State, task: Task, { trigger, cause, feedback, record, error }: WaitFailure): Reduced {
  const recorded = record === undefined ? state : withResult(state, task, record);
  const exit = HANDOFF_TRIGGERS.includes(trigger) ? exitOf(state, task.stage, trigger) : undefined;
  if (needsHandoff(recorded, task, exit)) return askHandoff(recorded, task, exit, undefined, feedback);
  const end: EndOf = { trigger, ...(cause === undefined ? {} : { cause }), ...(feedback === undefined ? {} : { feedback }) };
  const { state: advanced, effects } = advance(recorded, task, end);
  const live = activityOf(advanced, taskId(task));
  if (error === undefined || live?.error?.startsWith(NO_TRANSITION) !== true) return { state: advanced, effects };
  return { state: withActivity(advanced, { ...live, error }), effects };
}

// A condition passed: latched in passed (approval's pending approval answered), and passed fires once every condition of the stage is in. The
// same state when it was in already: CI passes again at every read (#1183)
function passCondition(state: State, { activity, task }: Wait, condition: WaitCondition): Reduced {
  if (activity.wait.passed.includes(condition)) return none(state);
  const passed = inOrder([...activity.wait.passed, condition]);
  const answered = condition === 'approval' ? withoutApproval(activity) : activity;
  const all = conditionsOf(stageOf(state.stages, activity.wait.stage)).every((c) => passed.includes(c));
  if (all) return fire(withActivity(state, ended(activity)), task, { trigger: 'passed' });
  return none(withActivity(state, { ...answered, wait: { ...activity.wait, passed } }));
}

/** One condition's outcome (#1181), the only way a wait moves or ends: pending takes it out of passed, passed latches it and fires passed once
 * every condition passed, a failure ends the wait and fires its trigger. The same state when nothing waits there or nothing changes. */
export function settle(state: State, activityId: string, condition: WaitCondition, outcome: WaitOutcome): Reduced {
  const found = waitOf(state, activityId);
  if (found === undefined) return none(state);
  const { activity, task } = found;
  if (outcome === 'passed') return passCondition(state, found, condition);
  if (outcome !== 'pending') return fire(withActivity(state, ended(activity)), task, outcome);
  if (!activity.wait.passed.includes(condition)) return none(state);
  return none(withActivity(state, { ...activity, wait: { ...activity.wait, passed: activity.wait.passed.filter((c) => c !== condition) } }));
}

/** The user's approve or feedback reaching a wait (#1181): approve passes the approval condition, feedback fires feedback with the text its
 * prompt renders as {feedback}. Undefined when the activity holds no wait, so a run's approval answers instead; the same state when the wait
 * holds no pending approval. */
export function answerWait(state: State, activityId: string, answer: WaitAnswer): Reduced | undefined {
  const activity = state.activities.find((a) => a.id === activityId);
  if (activity?.wait === undefined) return undefined;
  if (activity.approval === undefined) return none(state);
  if (answer.kind === 'approve') return settle(state, activityId, 'approval', 'passed');
  return settle(state, activityId, 'approval', { trigger: 'feedback', cause: 'feedback', feedback: answer.text });
}

// The merge condition of one wait (#1182): merged when the stage has that transition, over a merge already latched too, so a save that adds it
// fires it; else passed, once. Undefined when there is nothing to settle: no merge condition, no delivery yet, or a task its source is closing
function mergeOutcome(state: State, { activity, task }: Wait): WaitOutcome | undefined {
  const { stage, passed } = activity.wait;
  if (task.leaving || !conditionsOf(stageOf(state.stages, stage)).includes('merge')) return undefined;
  const isLatched = passed.includes('merge');
  if (!isLatched && !isDelivered(recordsOf(state, taskId(task)))) return undefined;
  if (exitOf(state, stage, 'merged') !== undefined) return { trigger: 'merged' };
  return isLatched ? undefined : 'passed';
}

/** Every wait checking merge, judged from its task's records (#1182) and reported through settle. One pass, so no event has to carry the merge:
 * the poll asks only about PRs not merged yet, and one merged before the wait started, or read during a Quit, never comes back. The same
 * state when nothing moves. */
export function settleMerges(state: State): Reduced {
  return state.activities.reduce<Reduced>((acc, { id }) => {
    const found = waitOf(acc.state, id);
    const outcome = found && mergeOutcome(acc.state, found);
    if (outcome === undefined) return acc;
    const next = settle(acc.state, id, 'merge', outcome);
    return { state: next.state, effects: [...acc.effects, ...next.effects] };
  }, none(state));
}

/** The activity's wait stopped (#1181): the user's Stop or a sleep (stopWait), its activity deleted, its task closed or deleted, its stage removed
 * or turned into another action. The wait and its approval go and the activity is stopped, with no transition; the same state when nothing waits. */
export function haltWait(state: State, activityId: string): State {
  const activity = state.activities.find((a) => a.id === activityId);
  return activity?.wait === undefined ? state : withActivity(state, stoppedWork(ended(activity)));
}

/** A task in a wait stage whose activity holds no wait, at a boot (#1191): what an old shape left there (an awaited approval, queued feedback)
 * goes, or nothing would ever start the wait; the poll after the boot does. A queued handoff its transition still waits for stays. A config
 * converted while the Hive was closed reaches the State as a save, after the boot: adoptHeld is the same rule there. */
export function bootedWait(state: State, activity: Activity): Activity {
  const stage = stageOf(state.stages, taskOfActivity(state, activity.id)?.stage);
  if (stage?.action !== 'wait' || activity.wait !== undefined || activity.workerId !== undefined) return activity;
  if (activity.handover !== undefined && transitionByKey(state.transitions, activity.handoffPending) !== undefined) return activity;
  const { approval: _approval, handover: _handover, ...rest } = withoutPendingHandoff(activity);
  return rest;
}

// What a wait going on under the conditions `stage` now checks (#1183): a removed one's pending state goes, approval's or the CI's, and an added
// one's starts from now, or nothing would ever settle it. The same state when the save moved neither, so it writes nothing
function refitted(state: State, activity: Wait['activity'], stage: Stage, passed: WaitCondition[]): Reduced {
  const kept = conditionsOf(stage);
  const { approval, ci, ...rest } = activity;
  const since = new Date().toISOString();
  const nextApproval = kept.includes('approval') ? approval ?? (passed.includes('approval') ? undefined : { since }) : undefined;
  const nextCi = kept.includes('ci') ? ci ?? freshCi(stage.name, since) : undefined;
  if (passed.length === activity.wait.passed.length && nextApproval === approval && nextCi === ci) return none(state);
  const next: Activity = { ...rest, ...(nextApproval === undefined ? {} : { approval: nextApproval }), ...(nextCi === undefined ? {} : { ci: nextCi }), wait: { ...activity.wait, passed } };
  return { state: withActivity(state, next), effects: ci === undefined && nextCi !== undefined ? [{ type: 'ciRead', activityId: activity.id }] : [] };
}

// One waiting activity under the new stages: a stage turned into another action halts the wait; a removed condition leaves passed, and passed
// fires once every remaining condition passed; else the wait goes on, refitted. A removed stage is placeHeld's (vanished-stages.ts).
function reconcileWait(state: State, { activity, task }: Wait): Reduced {
  const stage = stageOf(state.stages, activity.wait.stage);
  if (stage === undefined) return none(state);
  if (stage.action !== 'wait') return none(haltWait(state, activity.id));
  const kept = conditionsOf(stage);
  const passed = activity.wait.passed.filter((c) => kept.includes(c));
  // checked first: a removed condition that never passed leaves passed as it was, yet may leave every remaining one passed
  if (kept.every((c) => passed.includes(c))) return fire(withActivity(state, ended(activity)), task, { trigger: 'passed' });
  return refitted(state, activity, stage, passed);
}

// A task a save left in a wait stage with no wait on it: an awaited approval goes and the wait starts now, with its own when it checks one; a
// handoff or a run still queued for a transition the save took away goes too (#1191), and the wait starts with the save's action stages. One
// whose transition is there stays, the open session writing it included
function adoptHeld(state: State, activity: Activity): Reduced {
  const task = taskOfActivity(state, activity.id);
  const stage = task && stageOf(state.stages, task.stage);
  if (task === undefined || stage?.action !== 'wait' || activity.workerId !== undefined) return none(state);
  if (activity.approval !== undefined) return startWait(state, task);
  const isStale = (activity.handover !== undefined || activity.handoffPending !== undefined) && transitionByKey(state.transitions, activity.handoffPending) === undefined;
  return none(isStale ? withActivity(state, bootedWait(state, activity)) : state);
}

/** A save under the waits (#1181), run by setStages before the action stages act: each wait follows what its stage became, and a task
 * awaiting approval in a stage turned into a wait starts its wait. The same state when nothing changes. */
export function reconcileWaits(state: State): Reduced {
  return state.activities.reduce<Reduced>((acc, { id }) => {
    const live = acc.state.activities.find((a) => a.id === id);
    if (live === undefined) return acc;
    const found = waitOf(acc.state, id);
    const next = found === undefined ? (live.wait === undefined ? adoptHeld(acc.state, live) : none(acc.state)) : reconcileWait(acc.state, found);
    return { state: next.state, effects: [...acc.effects, ...next.effects] };
  }, none(state));
}

/** The PRs closed without a merge of the tasks whose wait still has merge pending, each link once (#1182): the poll reads them again, since one
 * reopened and merged on its host is what the wait is for. */
export const closedPrsAwaited = (state: State): string[] => [...new Set(state.activities.flatMap(({ id }) => {
  const found = waitOf(state, id);
  if (found === undefined) return [];
  const { stage, passed } = found.activity.wait;
  if (passed.includes('merge') || !conditionsOf(stageOf(state.stages, stage)).includes('merge')) return [];
  return recordsOf(state, taskId(found.task)).flatMap((r) => r.prs ?? []).filter((pr) => pr.state === 'closed').map((pr) => pr.url);
}))];
