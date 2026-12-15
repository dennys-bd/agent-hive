import type { Express, Request, Response } from 'express';
import type { DevTools } from './dev-tools.js';
import type { Logger } from './log.js';

const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
export const DEV_TOOLS_UNSUPPORTED_MESSAGE = 'Developer Tools does not apply to this Hive';
export const DEV_TOOLS_PANE_MESSAGE = 'the Developer Tools settings did not open';

export interface DevToolsRouteDeps {
  devTools: DevTools | undefined; // absent (an embedded server, the tests'): not supported
  log: Pick<Logger, 'error'>;
}

/** GET /dev-tools and POST /dev-tools/open (#937). The read is a GET although it runs a check: the page polls it, and a POST would count as a
 *  user action in the activity facts. Neither needs a live config. */
export function registerDevToolsRoutes(app: Express, { devTools, log }: DevToolsRouteDeps): void {
  app.get('/dev-tools', async (_req: Request, res: Response) => void res.json((await devTools?.info()) ?? { supported: false }));
  app.post('/dev-tools/open', async (_req: Request, res: Response) => {
    if (devTools?.isSupported !== true) return void res.status(HTTP_NOT_FOUND).json({ error: DEV_TOOLS_UNSUPPORTED_MESSAGE });
    try {
      await devTools.open();
      res.json({ ok: true });
    } catch (err) {
      log.error(`dev tools: the settings did not open: ${(err as Error).message}`);
      res.status(HTTP_SERVER_ERROR).json({ error: DEV_TOOLS_PANE_MESSAGE });
    }
  });
}
