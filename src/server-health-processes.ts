import type { Express, NextFunction, Request, Response } from 'express';
import type { EndAnswer, Sampler } from './health/sampler.js';
import type { EndTarget } from './health/types.js';
import { isRecord } from './rate-limits.js';
import { LOCAL_MACHINE } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
const HTTP_BAD_GATEWAY = 502;
const BODY_MESSAGE = 'o corpo precisa de machine, pid, startKey e ptyId, e de bootId numa distro';
const REFUSALS: Partial<Record<EndAnswer, { status: number; error: string }>> = {
  not_orphan: { status: HTTP_CONFLICT, error: 'o processo não é de um pty que terminou, ou uma atividade ainda o tem' },
  unproven: { status: HTTP_CONFLICT, error: 'o Hive não consegue provar que o processo é dele' },
  failed: { status: HTTP_BAD_GATEWAY, error: 'não foi possível encerrar o processo' },
};

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isPid = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 1; // 1 or less is init, a group or every process

function processIn(body: unknown): { machine: string; target: EndTarget } | undefined {
  if (!isRecord(body)) return undefined;
  const { machine, pid, startKey, ptyId, bootId } = body;
  if (!isText(machine) || !isPid(pid) || !isText(startKey) || !isText(ptyId)) return undefined;
  if (machine === LOCAL_MACHINE) return { machine, target: { pid, startKey, ptyId } };
  return isText(bootId) ? { machine, target: { pid, startKey, ptyId, bootId } } : undefined;
}

/** GET /health/processes (#978): the processes of each activity, and those without one (#981). The request itself takes the table, so none is read
 *  while nobody looks. A table that could not be read has no `at`, never a 503. POST /health/processes/end (#981): ends one without an activity. */
export function registerHealthProcessesRoute(app: Express, { sampler }: { sampler: Pick<Sampler, 'processes' | 'end'> }): void {
  app.get('/health/processes', (_req: Request, res: Response, next: NextFunction) => {
    sampler.processes().then((snapshot) => { res.json(snapshot); }, next);
  });
  app.post('/health/processes/end', async (req: Request, res: Response) => {
    const asked = processIn(req.body);
    if (asked === undefined) return void res.status(HTTP_BAD_REQUEST).json({ error: BODY_MESSAGE });
    const answer = await sampler.end(asked.machine, asked.target);
    const refusal = REFUSALS[answer];
    if (refusal === undefined) res.json({ outcome: answer });
    else res.status(refusal.status).json({ error: refusal.error, code: answer });
  });
}
