import type { Express, Request, Response } from 'express';
import type { WorktreesSizer } from './health/worktrees-size.js';
import type { TaskRouteDeps } from './server-tasks.js';

interface HealthWorktreesDeps extends Pick<TaskRouteDeps, 'requireLive'> { worktreesSize: Pick<WorktreesSizer, 'read'> }

/** GET /health/worktrees (#982): the last measure, from memory. The request is what makes a new one start, when it is due; it never waits
 *  for it. Behind requireLive, unlike /health: with no config there is no workspace to measure. */
export function registerHealthWorktreesRoute(app: Express, { requireLive, worktreesSize }: HealthWorktreesDeps): void {
  app.get('/health/worktrees', (_req: Request, res: Response) => {
    if (!requireLive(res)) return;
    res.json(worktreesSize.read());
  });
}
