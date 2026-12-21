// The copy of a task's documents to its source (#1262): the switch of one workspace, on the POST /settings chain as the variable routes, and a
// failed copy's retry and close.
import type { Express, Request, Response } from 'express';
import type { CopyDocument } from './document-copy.js';
import { UNKNOWN_TASK_MESSAGE } from './server-tasks.js';
import { SAVE_MESSAGE, type VariableRouteDeps, WORKSPACE_MESSAGE } from './server-variables.js';
import { taskId as idOf } from './tasks.js';
import { type Config, type CopiedKind, DOCUMENT_KINDS, type HiveEvent, isCopiedKind, type State } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
export const ON_MESSAGE = 'on: must be true or false';
export const COPY_KIND_MESSAGE = `kind: must be one of ${DOCUMENT_KINDS.filter(isCopiedKind).join(', ')}`;

export interface DocumentRouteDeps extends Pick<VariableRouteDeps, 'queueSave' | 'saveConfig' | 'log'> {
  requireLive(res: Response): { state: State; runtime: { config: Config } } | undefined;
  copy: CopyDocument;
  dispatch(event: HiveEvent): Promise<unknown>;
}

const bad = (res: Response, error: string): void => void res.status(HTTP_BAD_REQUEST).json({ error });

// The workspace is read on the chain, not at arrival: a Settings save queued first may have renamed or removed it
async function writeSwitch(deps: DocumentRouteDeps, res: Response, name: string, on: boolean): Promise<void> {
  const live = deps.requireLive(res);
  if (!live) return;
  const { config } = live.runtime;
  if (!config.comb.workspaces.some((w) => w.name === name)) return bad(res, WORKSPACE_MESSAGE);
  const workspaces = config.comb.workspaces.map((w) => (w.name === name ? { ...w, copyDocuments: on } : w));
  try {
    await deps.saveConfig({ ...config, comb: { ...config.comb, workspaces } });
  } catch (err) {
    deps.log.error(`copy-documents ${name}: hive.config.json not written (${err instanceof Error ? err.name : typeof err})`); // the class only: an fs error's message holds the home's path
    return void res.status(HTTP_SERVER_ERROR).json({ error: SAVE_MESSAGE });
  }
  res.json({ on });
}

// The task and the kind both copy routes act on, or the refusal already sent
function copyTarget(deps: DocumentRouteDeps, req: Request, res: Response): { taskId: string; kind: CopiedKind } | undefined {
  const live = deps.requireLive(res);
  if (!live) return undefined;
  const taskId = String(req.params.id);
  const { kind } = req.params;
  if (!isCopiedKind(kind)) return void bad(res, COPY_KIND_MESSAGE);
  if (!live.state.tasks.some((t) => idOf(t) === taskId)) return void bad(res, `id: ${UNKNOWN_TASK_MESSAGE}`);
  return { taskId, kind };
}

export function registerDocumentRoutes(app: Express, deps: DocumentRouteDeps): void {
  app.put('/workspaces/:workspace/copy-documents', async (req: Request, res: Response) => {
    const on = (req.body as { on?: unknown } | undefined)?.on;
    if (typeof on !== 'boolean') return bad(res, ON_MESSAGE);
    await deps.queueSave(() => writeSwitch(deps, res, String(req.params.workspace), on));
  });
  app.post('/tasks/:id/documents/:kind/copy', async (req: Request, res: Response) => {
    const target = copyTarget(deps, req, res);
    if (target === undefined) return;
    await deps.copy(target.taskId, target.kind); // never rejects: a new failure is in the state, and the page shows it from there
    res.json({ ok: true });
  });
  app.delete('/tasks/:id/documents/:kind/copy', async (req: Request, res: Response) => {
    const target = copyTarget(deps, req, res);
    if (target === undefined) return;
    await deps.dispatch({ type: 'documentCopyDismissed', ...target });
    res.json({ ok: true });
  });
}
