import { activityOf, withActivity } from './activities.js';
import { releaseRun, releaseWorker, withTask } from './reducer-kit.js';
import { flatten } from './flows.js';
import { haltWait } from './stage-wait.js';
import { chosenStage, destinationOf } from './stage-delete.js';
import { haltEvaluate } from './stage-evaluate.js';
import { enter, inAction, inFlow, stageOf, taskId } from './tasks.js';
import { haltGone } from './transit.js';
import type { Activity, Effect, Flow, Stage, State, Task, Worker } from './types.js';

// The tasks of the stages a setStages removes (#861), placed before the new stages land: out of orchestrator.ts, which is past 400 lines.
// Pure: new objects only.

/** The state with every task of a vanished stage placed; `before`, what settleEntries compares against, so a held task's plain rewrite reads as
 * no entry; and the effects a held Stop's end emits. */
export interface Placed { state: State; before: Task[]; effects: Effect[] }

// A Stop held for approval (#268) already came: its run ends now with no decision, as approvalExpired ends one, and the task halts
function endHold(state: State, moved: Task, live: Activity, worker: Worker & { runId: string }, gone: string): Pick<Placed, 'state' | 'effects'> {
  const { workerId: _workerId, approval: _approval, ...rest } = live;
  const freed = releaseRun({ ...withActivity(state, rest), workers: releaseWorker(state.workers, worker) }, worker, Date.now());
  return { state: haltGone(freed, moved, gone).state, effects: [{ type: 'release', ptyId: worker.runId }, { type: 'kill', slug: live.slug ?? '', ptyId: worker.runId }] };
}

// What a task the user chose a stage for carries (#368): the mark of a move by hand, or the next poll sends one that never started back to its source's entry
type ByChoice = Pick<Task, 'placedByHand'>;

// A task a worker or a stage action holds: a plain rewrite of its stage and entry, no enter, so no wait, action or onStart fires mid-run. A
// worker's run is marked stageGone and halts at its Stop; a wait or an evaluation holds no process of the Hive's to Stop at and its stage is
// gone, so it halts now, an evaluation's runs aborted (#877)
function placeHeld(acc: Placed, task: Task & { stage: string }, to: Stage, byChoice: ByChoice): Placed {
  const moved: Task = { ...task, stage: to.name, enteredAt: new Date().toISOString(), ...byChoice };
  const before = acc.before.map((c) => (taskId(c) === taskId(task) ? moved : c));
  const state = withTask(acc.state, moved);
  const live = activityOf(state, taskId(task));
  if (live === undefined) return { ...acc, state, before };
  if (live.wait !== undefined) return { ...acc, before, state: haltGone(haltWait(state, live.id), moved, task.stage).state }; // #1181: a held wait never outlives its stage
  if (live.evaluate !== undefined) {
    const halted = haltEvaluate(state, live.id);
    return { before, state: haltGone(halted.state, moved, task.stage).state, effects: [...acc.effects, ...halted.effects] };
  }
  const worker = state.workers.find((w) => w.id === live.workerId);
  if (worker?.status === 'approval' && worker.runId !== undefined) {
    const ended = endHold(state, moved, live, { ...worker, runId: worker.runId }, task.stage);
    return { before, state: ended.state, effects: [...acc.effects, ...ended.effects] };
  }
  return { ...acc, before, state: withActivity(state, { ...live, stageGone: task.stage }) };
}

/** Every task whose stage `stages` lacks, placed in destinationOf's stage (#861): a stopped one enters it as a move by hand would, keeping its
 * activity (setStages' settleEntries follows); a held one through placeHeld. The old flows are still `state.flows`. With no stage at
 * all the task is left where it is: the save refuses an empty flow. `moves` (#368) is what the user chose per stage; its tasks stay put at the next poll. */
export function placeVanished(state: State, flows: Flow[], moves: Readonly<Record<string, string>> = {}): Placed {
  const { stages } = flatten(flows);
  return state.tasks.reduce<Placed>((acc, task) => {
    if (!inFlow(task) || stageOf(stages, task.stage) !== undefined) return acc; // #566: a task outside the flow never moves into one on its own
    // #565: a save that would strand a task was refused (strandedRefusal); only a boot over a hand-edited file falls back to the comb's first stage
    const to = destinationOf(task, task.stage, state.flows, flows, moves) ?? stages[0];
    if (to === undefined) return acc;
    const byChoice: ByChoice = chosenStage(task.stage, flows, moves) === undefined ? {} : { placedByHand: true };
    const live = activityOf(acc.state, taskId(task));
    const isHeld = live?.workerId !== undefined || inAction(live);
    return isHeld ? placeHeld(acc, task, to, byChoice) : { state: withTask(acc.state, { ...enter(task, to), ...byChoice }), before: acc.before, effects: acc.effects };
  }, { state, before: state.tasks, effects: [] });
}
