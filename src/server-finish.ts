import type { Express, Request, Response } from 'express';
import { isForced, runDeletion } from './activity-delete.js';
import { deletedAtEnd, type FinishBlocker, finishBlocker } from './end.js';
import { DELETING_MESSAGE, LEAVING_MESSAGE, refuse, RUNNING_MESSAGE, SETUP_RUNNING_MESSAGE, type TaskRouteDeps, UNKNOWN_TASK_MESSAGE } from './server-tasks.js';

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const IN_FLOW_MESSAGE = 'the task is in a flow';
// Built on call, not at load: server-tasks.ts imports this module, so its messages are not initialized yet while this one loads
const finishMessage = (blocker: FinishBlocker): string => ({
  inFlow: IN_FLOW_MESSAGE, running: RUNNING_MESSAGE, deleting: DELETING_MESSAGE, setup: SETUP_RUNNING_MESSAGE, leaving: LEAVING_MESSAGE,
})[blocker];

/** POST /tasks/:id/finish (#1393): the end by hand. Its deletion runs here, in the request, so git's refusal reaches the user's confirm; the
 * event then writes the source. The answer is the delete route's: a refusal by the source shows on the task. */
export function registerFinishRoute(app: Express, deps: TaskRouteDeps): void {
  app.post('/tasks/:id/finish', async (req: Request, res: Response) => {
    const current = deps.requireLive(res);
    if (!current) return;
    const taskId = req.params.id as string;
    const task = current.state.tasks.find((c) => c.item.itemId === taskId);
    if (!task) return refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_TASK_MESSAGE });
    const blocker = finishBlocker(task, current.state);
    if (blocker !== undefined) return refuse(res, { status: HTTP_CONFLICT, message: finishMessage(blocker) });
    const live = deletedAtEnd(task, current.state);
    if (live !== undefined && !(await runDeletion(deps, current, { task, live, force: isForced(req), name: 'finish' }, res))) return;
    await deps.dispatch({ type: 'finishTask', taskId, ...(live && { activityId: live.id }) }); // the id outlives a rename of the source while git ran
    res.json({ removed: true });
  });
}
