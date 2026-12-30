import type { Express, Request, Response } from 'express';
import { keptOutOf } from './kept-out.js';
import { refuse, type TaskRouteDeps, UNKNOWN_TASK_MESSAGE } from './server-tasks.js';

// Settings' "let back in" (#1392), out of server-tasks.ts, which is near 400 lines. It acts at once, outside the form's save, and forces no
// poll: the source's next one brings the task.
const HTTP_NOT_FOUND = 404;

export function registerKeptOutRoute(app: Express, { requireLive, dispatch }: Pick<TaskRouteDeps, 'requireLive' | 'dispatch'>): void {
  app.delete('/sources/:name/kept-out/:itemId', async (req: Request, res: Response) => {
    const current = requireLive(res);
    if (!current) return;
    const source = req.params.name as string;
    const itemId = req.params.itemId as string;
    if (!keptOutOf(current.state, source).some((k) => k.itemId === itemId)) return refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_TASK_MESSAGE });
    await dispatch({ type: 'letBackIn', source, itemId });
    res.json({ ok: true });
  });
}
