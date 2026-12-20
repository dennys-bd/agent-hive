import type { Express, Request, Response } from 'express';
import type { Logger } from './log.js';
import { type Telemetry, TelemetryRefused } from './telemetry.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY = 429;
const HTTP_SERVER_ERROR = 500;
const ROW = /^\d{1,15}$/;
export const TOO_MANY_MESSAGE = 'too many changes: restart the Hive to turn telemetry on again';

export interface TelemetryRouteDeps { telemetry: Telemetry; log: Pick<Logger, 'error'> }

function refuse(res: Response, { reason }: TelemetryRefused): void {
  if (reason === 'too_many') res.status(HTTP_TOO_MANY).json({ error: TOO_MANY_MESSAGE });
  else res.status(HTTP_CONFLICT).json({ error: `telemetry is not available here: ${reason}` });
}

/** The telemetry answer and its history (#761). None needs a live config: the first-use tour and Settings ask in setup mode too. */
export function registerTelemetryRoutes(app: Express, { telemetry, log }: TelemetryRouteDeps): void {
  const answer = (res: Response, failure: string, read: () => unknown): void => {
    try {
      res.json(read());
    } catch (err) {
      if (err instanceof TelemetryRefused) {
        refuse(res, err);
        return;
      }
      log.error(`telemetry: ${failure}: ${err instanceof Error ? err.message : String(err)}`);
      res.status(HTTP_SERVER_ERROR).json({ error: failure });
    }
  };
  app.get('/telemetry', (_req: Request, res: Response) => answer(res, 'the status was not read', () => telemetry.info()));
  app.get('/telemetry/events', (req: Request, res: Response) => {
    const { before } = req.query;
    if (before !== undefined && (typeof before !== 'string' || !ROW.test(before))) return void res.status(HTTP_BAD_REQUEST).json({ error: 'before must be a whole number' });
    answer(res, 'the history was not read', () => telemetry.page(before === undefined ? undefined : Number(before)));
  });
  app.put('/telemetry', (req: Request, res: Response) => {
    const enabled: unknown = (req.body as { enabled?: unknown } | undefined)?.enabled;
    if (typeof enabled !== 'boolean') return void res.status(HTTP_BAD_REQUEST).json({ error: 'enabled must be a boolean' });
    answer(res, 'the answer was not saved', () => telemetry.choose(enabled));
  });
  app.delete('/telemetry', (_req: Request, res: Response) => answer(res, 'the id and the history were not deleted', () => telemetry.erase()));
}
