// Finish by hand (#1393): the end for a task outside the flow, or again for one whose end failed. Out of orchestrator.ts, past 400 lines. Pure.
import { activityOf } from './activities.js';
import { deleteWork } from './delete-activity.js';
import { finishBlocker } from './end.js';
import { clearedError, none, type Reduced } from './reducer-kit.js';
import { taskId } from './tasks.js';
import { atEnd } from './transit.js';
import type { State } from './types.js';

/** The route already ran the end's git: `deleting` is its mark, so it does not refuse here, and the marked activity goes as a delete's does. */
export function finishTask(state: State, id: string): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  if (task === undefined) return none(state);
  const blocker = finishBlocker(task, state);
  if (blocker !== undefined && blocker !== 'deleting') return none(state); // a stale event, as a stale move is
  const live = activityOf(state, id);
  const removed = live?.deleting ? deleteWork(state, task, live) : state;
  const { state: ended, effects } = atEnd(clearedError(removed, task), task, task.ending ?? '');
  return { state: ended, effects };
}
