import type { Express, Request, Response } from 'express';
import type { Sampler } from './health/sampler.js';

/** GET /health (#975): what the sampler holds, read from memory. Never a 503: a figure not read yet is absent, and the daemon's own are always true. */
export function registerHealthRoute(app: Express, { sampler }: { sampler: Pick<Sampler, 'snapshot'> }): void {
  app.get('/health', (_req: Request, res: Response) => {
    res.json(sampler.snapshot());
  });
}
