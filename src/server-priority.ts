import type { Express, Request, Response } from 'express';
import { canPrioritize } from './priority.js';
import { LEAVING_MESSAGE, OUTSIDE_FLOW_MESSAGE, refuse, RUNNING_MESSAGE, type TaskRouteDeps, UNKNOWN_TASK_MESSAGE } from './server-tasks.js';
import { inFlow } from './tasks.js';
import { PRIORITY_MOVES, type PriorityMove, type Task } from './types.js';

// Prioritize, deprioritize and back to the normal order (#1394), out of server-tasks.ts, which is near 400 lines.

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const MOVE_MESSAGE = `to must be one of: ${PRIORITY_MOVES.join(', ')}`;
const EPIC_MESSAGE = 'an epic follows its children and takes no priority';

const isMove = (value: unknown): value is PriorityMove => (PRIORITY_MOVES as readonly unknown[]).includes(value);

// Why canPrioritize said no, in the words the other routes use
function refusalOf(task: Task): string {
  if (!inFlow(task)) return OUTSIDE_FLOW_MESSAGE;
  if (task.item.epic !== undefined) return EPIC_MESSAGE;
  return task.leaving ? LEAVING_MESSAGE : RUNNING_MESSAGE;
}

/** POST /tasks/:id/priority (#1394), `{ to }`: one setPriority dispatched, `{ ok: true }`. The next worker that frees reads the new order. */
export function registerPriorityRoute(app: Express, { requireLive, dispatch }: Pick<TaskRouteDeps, 'requireLive' | 'dispatch'>): void {
  app.post('/tasks/:id/priority', async (req: Request, res: Response) => {
    const current = requireLive(res);
    if (!current) return;
    const taskId = req.params.id as string;
    const to = (req.body as { to?: unknown } | undefined)?.to;
    const task = current.state.tasks.find((c) => c.item.itemId === taskId);
    if (!task) return refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_TASK_MESSAGE });
    if (!isMove(to)) return refuse(res, { status: HTTP_BAD_REQUEST, message: MOVE_MESSAGE });
    if (!canPrioritize(task, current.state)) return refuse(res, { status: HTTP_CONFLICT, message: refusalOf(task) });
    await dispatch({ type: 'setPriority', taskId, to });
    res.json({ ok: true });
  });
}
