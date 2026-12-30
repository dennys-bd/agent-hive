// Finish by hand (#1393): the end for a task outside the flow, or again for one whose end failed. Out of orchestrator.ts, past 400 lines. Pure.
import { taskOfActivity } from './activities.js';
import { deleteWork } from './delete-activity.js';
import { finishBlocker } from './end.js';
import { beingDeleted, clearedError, none, type Reduced } from './reducer-kit.js';
import { taskId } from './tasks.js';
import { atEnd } from './transit.js';
import type { HiveEvent, State } from './types.js';

/** With `activityId` the route just ran the end's git on it: that activity goes whatever happened to the task meanwhile, so its `deleting` mark
 * never outlives its worktree, and the task is found through it, since a save may have renamed its source. */
export function finishTask(state: State, { taskId: id, activityId }: Extract<HiveEvent, { type: 'finishTask' }>): Reduced {
  const deleted = activityId === undefined ? undefined : beingDeleted(state, activityId);
  const task = deleted === undefined ? state.tasks.find((c) => taskId(c) === id) : taskOfActivity(state, deleted.id);
  if (task === undefined) return none(state);
  const removed = deleted === undefined ? state : deleteWork(state, task, deleted);
  if (finishBlocker(task, removed) !== undefined) return none(removed); // a stale event, as a stale move is
  const { state: ended, effects } = atEnd(clearedError(removed, task), task, task.ending ?? '');
  return { state: ended, effects };
}
