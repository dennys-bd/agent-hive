import type { Express, Request, Response } from 'express';
import type { CommandRunStore } from './command-runs.js';
import type { ConsoleStore } from './console.js';
import type { TaskRouteDeps } from './server-tasks.js';

const HTTP_NOT_FOUND = 404;
const UNKNOWN_CHANNEL_MESSAGE = 'canal desconhecido';
const UNKNOWN_WORKSPACE_MESSAGE = 'workspace desconhecido';

type ConsoleRouteDeps = Pick<TaskRouteDeps, 'requireLive'> & {
  consoleStore: Pick<ConsoleStore, 'channels' | 'history' | 'clear'>;
  commandRuns: Pick<CommandRunStore, 'list' | 'recentLines'>;
};

/** The console's two reads (#353): the channels, and one channel's finished runs as text plus its live runs, which the page then reads over
 * the pty socket (#407); and the drawer's limpar (#537), which drops a channel's finished runs. Runs begin and end in the spawner. An unknown
 * channel (a daemon restart emptied it) is a 404, and the page drops it. */
export function registerConsoleRoutes(app: Express, { requireLive, consoleStore, commandRuns }: ConsoleRouteDeps): void {
  // #971: every activity's in one list, since the page shows many at once; read again on each console event. A deleted activity's runs stay
  // in the store until a restart, and are not listed
  app.get('/command-runs', (_req: Request, res: Response) => {
    const live = requireLive(res);
    if (!live) return;
    const ids = new Set(live.state.activities.map((activity) => activity.id));
    res.json(commandRuns.list().filter((run) => ids.has(run.activityId)));
  });
  // #972: what the command picker offers again. A typed line may hold a secret, so this is the only place that lists them, from memory
  app.get('/command-lines', (req: Request, res: Response) => {
    const live = requireLive(res);
    if (!live) return;
    const { workspace } = req.query;
    if (typeof workspace !== 'string' || !live.state.workspaces.includes(workspace)) return void res.status(HTTP_NOT_FOUND).json({ error: UNKNOWN_WORKSPACE_MESSAGE });
    res.json(commandRuns.recentLines(workspace));
  });
  app.get('/console', (_req: Request, res: Response) => {
    if (!requireLive(res)) return;
    res.json(consoleStore.channels());
  });
  app.get('/console/:id', (req: Request, res: Response) => {
    if (!requireLive(res)) return;
    const { run } = req.query; // a commands stage's tab: only that execution's runs (#755)
    const view = consoleStore.history(req.params.id as string, typeof run === 'string' && run !== '' ? run : undefined);
    if (!view) return void res.status(HTTP_NOT_FOUND).json({ error: UNKNOWN_CHANNEL_MESSAGE });
    res.json(view);
  });
  app.post('/console/:id/clear', (req: Request, res: Response) => {
    if (!requireLive(res)) return;
    if (!consoleStore.clear(req.params.id as string)) return void res.status(HTTP_NOT_FOUND).json({ error: UNKNOWN_CHANNEL_MESSAGE });
    res.json({ ok: true });
  });
}
