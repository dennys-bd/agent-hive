import { activityOf } from './activities.js';
import { withColumnWrite } from './column-write.js';
import { startDeleteActivity } from './delete-activity.js';
import { none, type Reduced, settleEntries, shouldWrite, sourceWrites, withTask } from './reducer-kit.js';
import { flowOf } from './flows.js';
import { allDone, depthOf, epicStage } from './task-tree.js';
import { enter, inFlow, isDue, onSource, sourceOf, stageOf, taskId } from './tasks.js';
import { follow } from './transit.js';
import { exitOf, outgoing } from './transitions.js';
import { END, type Stage, type State, type Task } from './types.js';

// A show epic's stage follows its children (#31): one pass after every event, so whatever moved a child (a poll, a stage end, a move by hand,
// an item re-read) moves its epic in the same reduction. Within the epic's own flow (#723). Out of orchestrator.ts, past 400 lines. Pure: a
// pass that moves nothing returns the state itself, which reduce's identity checks rely on.

// Into `target` as a move by hand enters it (moveToStage): the target's first door on the task's source written, marked until a poll shows it
// (#889), and the entry settled
function plainMove(state: State, task: Task, target: Stage): Reduced {
  const [entry] = onSource(target.from, task.item.source) ?? [];
  const write = shouldWrite(task, entry);
  const written = write ? withColumnWrite(task, entry, new Date().toISOString()) : task;
  return {
    state: settleEntries(state.tasks, withTask(state, enter(written, target))),
    effects: write ? [{ type: 'setColumn', itemId: taskId(task), column: entry }] : [],
  };
}

const placedOf = (state: State, task: Task): Task | undefined => state.tasks.find((t) => taskId(t) === taskId(task));

// One move from the epic's stage to `target`, as a child makes one (#213): the first transition configured straight there, in the config's
// order whatever its trigger, its sources written; none, a plain move. The stages in between are never walked. Then the target's onStart,
// which a child's run writes as it starts there and an epic never runs, after those writes (#515). A leaving action holds the epic where it
// was, with no onStart
function moved(state: State, task: Task, target: Stage): Reduced {
  const direct = outgoing(state.transitions, task.stage).find((t) => t.to === target.name);
  const went: Reduced = direct === undefined ? plainMove(state, task, target) : follow(state, task, direct);
  const placed = placedOf(went.state, task);
  if (placed === undefined || placed.stage !== target.name) return went;
  const started = sourceWrites(placed, onSource(target.onStart, sourceOf(placed)));
  return { state: withTask(went.state, started.task), effects: [...went.effects, ...started.effects] };
}

// The one stage action an epic runs (#856): its last stage's delete activity, when its source's epicDeleteActivity stamped it on. Its answer,
// activityDeleted, advances the epic through this same done exit, as it does a task's
const deletesFirst = (task: Task, last: Stage): boolean => last.action === 'deleteActivity' && task.item.epic?.deleteActivity === true;

// Out through the last stage's done exit to end once that stage is due (#213): the epic waits its `after` there as any task does. isDue is
// checked on each reduction, not scheduled: the polls keep reductions coming. The stage's own action never runs for it (#31), but for a
// delete activity its source allows (#856), which goes first. No such exit, or not due yet: the state itself
function ended(state: State, task: Task, last: Stage): Reduced {
  const exit = exitOf(state, last.name, 'done');
  if (exit === undefined || exit.to !== END || !isDue(task, last, Date.now())) return none(state);
  return deletesFirst(task, last) ? startDeleteActivity(state, task) : follow(state, task, exit);
}

// The epic just moved into its last stage closes its issue, as a normal card's merged PR does (#843), unless the transition it took writes a
// close already, or the stage's onStart, which moved wrote too. Every source type supports close (SOURCE_ACTIONS); sourceWrites skips a
// task its source no longer has, and closes a hive epic on its own (#1086)
function closedOnEntry(into: Reduced, task: Task, placed: Task, last: Stage): Reduced {
  const direct = outgoing(into.state.transitions, task.stage).find((t) => t.to === last.name);
  const written = [...(onSource(direct?.sources, sourceOf(task)) ?? []), ...(onSource(last.onStart, sourceOf(task)) ?? [])];
  if (written.some((a) => a.type === 'close')) return into;
  const closed = sourceWrites(placed, [{ type: 'close' }]);
  return { state: withTask(into.state, closed.task), effects: [...into.effects, ...closed.effects] };
}

// Every child done (#213): into the last stage by the same move as any other (In Review → Done writes its move Done), its issue closed
// (#843), then, in the same pass, out through its end once due. Without such an exit it sits in the last stage
function finished(state: State, task: Task, last: Stage): Reduced {
  const entering = task.stage !== last.name;
  const went = entering ? moved(state, task, last) : none(state);
  const reached = placedOf(went.state, task);
  if (reached === undefined || reached.stage !== last.name || reached.leaving) return went;
  const into = entering ? closedOnEntry(went, task, reached, last) : went;
  const placed = placedOf(into.state, task) ?? reached;
  const out = ended(into.state, placed, last);
  return out.state === into.state ? into : { state: out.state, effects: [...into.effects, ...out.effects] };
}

// The epic's own flow, never the flattened comb (#723): with a second flow after it in the config, the comb's last stage is that flow's,
// and an epic finished in Done would be moved into it as soon as its last child left. An epic in no flow is not followed, as inFlow says (#566)
function followed(state: State, task: Task): Reduced {
  const stages = flowOf(state.flows, task.stage)?.stages ?? [];
  const last = stages.at(-1);
  if (last === undefined) return none(state);
  if (allDone(state.tasks, taskId(task), stages)) return finished(state, task, last);
  const name = epicStage(state.tasks, stages, task);
  const target = name === undefined || name === task.stage ? undefined : stageOf(stages, name);
  return target === undefined ? none(state) : moved(state, task, target);
}

// A leaving epic waits for its source's answer, and one whose source action failed keeps its error: taking the
// exit again would write the same refused action after every event. One whose activity is being deleted waits for that delete, as isIdle
// does (#353): an archive taken now answers before it and its closeTask is refused by the mark; activityDeleted's advance takes the exit then.
// One outside the flow stays there (#566): a poll that stamps epic on it must not move it in; only move-to brings it back.
// One still awaiting approval waits for the answer (#783): a move now would drop the approval and leave its held run with no approve to end it
const follows = (state: State, task: Task): boolean => {
  const activity = activityOf(state, taskId(task));
  return task.item.epic !== undefined && inFlow(task) && !task.leaving && activity?.error === undefined && !activity?.deleting && activity?.approval === undefined;
};

/** Every show epic moved where its children put it (#31), deepest first, so a parent epic reads its sub-epics already moved. reduce runs it
 * after every event. */
export function followEpics(state: State): Reduced {
  const epics = state.tasks.filter((t) => follows(state, t));
  if (epics.length === 0) return none(state);
  const deepestFirst = epics.sort((a, b) => depthOf(state.tasks, taskId(b)) - depthOf(state.tasks, taskId(a))); // `epics` is filter's own copy
  return deepestFirst.reduce<Reduced>((acc, epic) => {
    const current = acc.state.tasks.find((t) => taskId(t) === taskId(epic));
    if (current === undefined) return acc;
    const next = followed(acc.state, current);
    return next.state === acc.state ? acc : { state: next.state, effects: [...acc.effects, ...next.effects] };
  }, none(state));
}
