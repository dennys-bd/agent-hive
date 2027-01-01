import type { Express, NextFunction, Request, Response } from 'express';
import type { Sampler } from './health/sampler.js';

/** GET /health/processes (#978): the processes of each activity. The request itself takes the table, so none is read while nobody looks. A table
 *  that could not be read has no `at`, never a 503. */
export function registerHealthProcessesRoute(app: Express, { sampler }: { sampler: Pick<Sampler, 'processes'> }): void {
  app.get('/health/processes', (_req: Request, res: Response, next: NextFunction) => {
    sampler.processes().then((snapshot) => { res.json(snapshot); }, next);
  });
}
