// What the caps count (#459, #475, #727, #1401): every worker, a stage run (automatic, started by hand, held for approval, backing off) and a
// commands or evaluate stage's run; never a free session, a copy or a terminal. Pure and free of Node, so the reducer and the flowchart's
// nodes count alike.
import { heldRun, taskOfActivity, taskOfWorker } from './activities.js';
import { resolveWorkspace } from './tasks.js';
import type { Activity, State, Task, Worker } from './types.js';

type Counted = Pick<State, 'workers' | 'tasks' | 'activities' | 'activityRecords'>;

const isCounted = (worker: Worker): boolean => worker.status !== 'empty' && !worker.freeSession;

/** The workers the global cap counts. */
export const workerCount = (workers: Worker[]): number => workers.filter(isCounted).length;

// The activity whose commands or evaluate run holds the worker (#727, #877): that worker names no activity itself
const heldBy = (state: Counted, worker: Worker): Activity | undefined => state.activities.find((a) => heldRun(a)?.workerId === worker.id);

// The task a worker runs for, whatever kind of run it is; none once the task left the Hive
function workerTask(state: Counted, worker: Worker): Task | undefined {
  const own = taskOfWorker(state, worker);
  if (own !== undefined) return own;
  const held = heldBy(state, worker);
  return held === undefined ? undefined : taskOfActivity(state, held.id);
}

// The stage a worker's run counts against: its task's, or the held run's own, which a save that deletes the stage leaves behind its task (#861)
const stageOfWorker = (state: Counted, worker: Worker): string | undefined => taskOfWorker(state, worker)?.stage ?? heldRun(heldBy(state, worker))?.stage;

/** The workers a stage's cap counts. */
export const stageWorkerCount = (state: Counted, stage: string): number =>
  state.workers.filter((w) => isCounted(w) && stageOfWorker(state, w) === stage).length;

/** The workers a workspace's cap counts (#1401): those whose task resolves to it, as a task about to start does. Not the activity's
 * workspace, which can keep an older name. */
export const workspaceWorkerCount = (state: Counted & Pick<State, 'workspaces' | 'sourceWorkspaces'>, workspace: string): number =>
  state.workers.filter((w) => {
    const task = isCounted(w) ? workerTask(state, w) : undefined;
    return task !== undefined && resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks) === workspace;
  }).length;
