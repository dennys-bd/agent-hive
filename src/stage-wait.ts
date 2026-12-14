import { taskOfActivity, withActivity } from './activities.js';
import { withResult } from './record-kit.js';
import { ensureActivity, none, type Reduced, sourceWrites, stoppedWork, withTask } from './reducer-kit.js';
import { onSource, sourceOf, stageOf } from './tasks.js';
import { advance, type EndOf } from './transit.js';
import { WAIT_CONDITIONS, type Activity, type Stage, type StageWait, type State, type Task, type Trigger, type WaitCondition } from './types.js';

// A wait stage (#1181), beside stage-ci.ts and out of orchestrator.ts, which is over 800 lines. Pure: every function returns new objects. Every
// condition reports through settle and nothing else ends a wait, so the conditions later nodes add only need their own reader.

/** A condition's negative outcome, or passed, as settle fires it: its trigger, the try's cause, the user's feedback, and what goes on the record. */
export interface WaitFailure { trigger: Trigger; cause?: string; feedback?: string; record?: Record<string, unknown> }
export type WaitOutcome = 'passed' | 'pending' | WaitFailure;
/** The user's answer to a wait's pending approval. */
export type WaitAnswer = { kind: 'approve' } | { kind: 'feedback'; text: string };

/** The conditions a stage checks; none on a stage that is no wait. */
export const conditionsOf = (stage: Pick<Stage, 'conditions'> | undefined): readonly WaitCondition[] => stage?.conditions ?? [];

const inOrder = (passed: readonly WaitCondition[]): WaitCondition[] => WAIT_CONDITIONS.filter((c) => passed.includes(c));
const withoutApproval = ({ approval: _approval, ...rest }: Activity): Activity => rest;
// the activity with the wait gone: its approval, which only the wait held, goes with it
const ended = (activity: Activity): Activity => {
  const { wait: _wait, ...rest } = withoutApproval(activity);
  return rest;
};

/** A wait stage starts on the task (#1181): its onStart list written in order, the wait on the activity, born for it when it has none, its last
 * stop and error cleared, and the approval pending from now when the stage checks it. No worker, no worktree: nothing runs here. */
export function startWait(given: State, task: Task): Reduced {
  const stage = stageOf(given.stages, task.stage);
  const born = ensureActivity(given, task);
  if (!born || stage?.action !== 'wait') return none(given); // dueActions and start only pass a task with a workspace
  const written = sourceWrites(task, onSource(stage.onStart, sourceOf(task)));
  const { stopped: _stopped, stoppedAt: _stoppedAt, error: _error, approval: _approval, ...unstopped } = born.activity;
  const since = new Date().toISOString();
  const approval = conditionsOf(stage).includes('approval') ? { approval: { since } } : {};
  const waiting: Activity = { ...unstopped, ...approval, wait: { stage: stage.name, since, passed: [] } };
  return { state: withActivity(withTask(born.state, written.task), waiting), effects: written.effects };
}

interface Wait { activity: Activity & { wait: StageWait }; task: Task }

// The wait `activityId` holds, with its task; undefined during a Quit, for an activity holding none, and once the task left
function waitOf(state: State, activityId: string): Wait | undefined {
  if (state.cleanStop) return undefined;
  const activity = state.activities.find((a) => a.id === activityId);
  const task = activity && taskOfActivity(state, activity.id);
  return activity?.wait && task ? { activity: { ...activity, wait: activity.wait }, task } : undefined;
}

// The wait's end: the record written when the outcome carries one, then the trigger through advance, which stops the task in its stage with
// NO_TRANSITION when no transition takes it
function fire(state: State, task: Task, { trigger, cause, feedback, record }: WaitFailure): Reduced {
  const recorded = record === undefined ? state : withResult(state, task, record);
  const end: EndOf = { trigger, ...(cause === undefined ? {} : { cause }), ...(feedback === undefined ? {} : { feedback }) };
  const { state: advanced, effects } = advance(recorded, task, end);
  return { state: advanced, effects };
}

// A condition passed: latched in passed (approval's pending approval answered), and passed fires once every condition of the stage is in
function passCondition(state: State, { activity, task }: Wait, condition: WaitCondition): Reduced {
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
 * prompt renders as {feedback}. Undefined when the activity holds no wait, so the gate's paths answer instead; the same state when the wait
 * holds no pending approval. */
export function answerWait(state: State, activityId: string, answer: WaitAnswer): Reduced | undefined {
  const activity = state.activities.find((a) => a.id === activityId);
  if (activity?.wait === undefined) return undefined;
  if (activity.approval === undefined) return none(state);
  if (answer.kind === 'approve') return settle(state, activityId, 'approval', 'passed');
  return settle(state, activityId, 'approval', { trigger: 'feedback', cause: 'feedback', feedback: answer.text });
}

/** The activity's wait stopped (#1181): the user's Stop or a sleep (stopWait), its activity deleted, its task closed or deleted, its stage removed
 * or turned into another action. The wait and its approval go and the activity is stopped, with no transition; the same state when nothing waits. */
export function haltWait(state: State, activityId: string): State {
  const activity = state.activities.find((a) => a.id === activityId);
  return activity?.wait === undefined ? state : withActivity(state, stoppedWork(ended(activity)));
}
