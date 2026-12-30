// A task's priority (#1394): where the user put it in the automation's whole order, until it starts or leaves the flow. Pure and free of
// Node, so the reducer, the route and the menus read one rule.
import { activityOf, type WorkState } from './activities.js';
import { inAction, inFlow, taskId } from './tasks.js';
import type { PriorityMove, State, Task } from './types.js';

/** Whether the task takes a priority: one a worker may still start. Auto off does not matter: the priority counts once auto is on. */
export function canPrioritize(task: Task, state: WorkState): boolean {
  const live = activityOf(state, taskId(task));
  return inFlow(task) && task.item.epic === undefined && !task.leaving && live?.workerId === undefined && !inAction(live);
}

/** The task in the normal order: the key goes, never a 0. */
export const unprioritized = ({ priority: _priority, ...task }: Task): Task => task;

/** The tasks with `id` put ahead of every other, after them, or back in the normal order. The latest one put first goes first, the latest one
 * put last goes last. */
export function withPriority(tasks: Task[], id: string, to: PriorityMove): Task[] {
  const all = tasks.map((task) => task.priority ?? 0);
  const next = to === 'first' ? Math.max(0, ...all) + 1 : Math.min(0, ...all) - 1;
  return tasks.map((task) => (taskId(task) !== id ? task : to === 'normal' ? unprioritized(task) : { ...task, priority: next }));
}

/** The reducer's setPriority: the same state for a task that is unknown or takes none (the route refused it; a race is a no-op). */
export function setPriority(state: State, id: string, to: PriorityMove): State {
  const task = state.tasks.find((c) => taskId(c) === id);
  return task === undefined || !canPrioritize(task, state) ? state : { ...state, tasks: withPriority(state.tasks, id, to) };
}
