import { activityOf } from './activities.js';
import { createdRemovalBlocker, inFlow, type Runs, taskId } from './tasks.js';
import { type Activity, END_DEFAULTS, isLeaving, type SourceAction, type State, type Task } from './types.js';

// The end's rules (#1393), shared by the reducer, the finish route and the UI's confirm. Pure, and no Node import: the page bundles it.

const isSame = (a: SourceAction, b: SourceAction): boolean => a.type === b.type && (a.type !== 'move' || (b.type === 'move' && a.column === b.column));

/** What a task writes on its source as it reaches the end: the transition's actions then the end's, an exact repeat once, and at most one
 * leaving action, last. The end's wins: after one of them the item is no longer there for the other. */
export function endActions(arrow: readonly SourceAction[] | undefined, end: readonly SourceAction[] | undefined): SourceAction[] {
  const staying = [...(arrow ?? []), ...(end ?? [])].filter((a) => !isLeaving(a));
  const leaving = end?.find(isLeaving) ?? arrow?.find(isLeaving);
  return [...staying.filter((a, i) => staying.findIndex((b) => isSame(a, b)) === i), ...(leaving === undefined ? [] : [leaving])];
}

/** The activity the end deletes before it writes the source: the task's live one with a worktree, while Settings says so. Never a local one,
 * whose checkout is the user's (#444), nor a show epic's, which epicDeleteActivity decides (#856). */
export function deletedAtEnd(task: Task, state: Pick<State, 'activities' | 'activityRecords' | 'end'>): Activity | undefined {
  if (!(state.end ?? END_DEFAULTS).deleteActivity || task.item.epic !== undefined) return undefined;
  const live = activityOf(state, taskId(task));
  return live?.worktree === undefined || live.local ? undefined : live;
}

/** Why a task may not be finished. The route, the reducer and the menus share it. inFlow: its transitions take it to the end, unless one did
 * and the end failed. */
export type FinishBlocker = 'inFlow' | 'running' | 'deleting' | 'setup' | 'leaving';

export function finishBlocker(task: Task, state: Runs): FinishBlocker | undefined {
  if (inFlow(task) && task.ending === undefined) return 'inFlow';
  if (task.leaving) return 'leaving';
  if (activityOf(state, taskId(task))?.setup) return 'setup';
  return createdRemovalBlocker(task, state);
}
