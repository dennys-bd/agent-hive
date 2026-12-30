// A new empty workspace (#1400): one route per step, called in order by the page, and the reads of its dialog. The server keeps nothing between
// two steps. No GET here wakes a stopped distro or waits for a Node.
import type { Express, Request, Response } from 'express';
import { machineQuery } from './config-machines.js';
import type { Logger } from './log.js';
import { unavailableRefusal } from './machines.js';
import { checkFolder, createFolder, type NewFolderDeps } from './new-workspace-folder.js';
import { newWorkspaceRow } from './new-workspace-row.js';
import type { NewWorkspacePlace } from './new-workspace-types.js';
import { samePath } from './same-path.js';
import type { Runtime } from './server.js';
import { WORKSPACE_NAME } from './tasks.js';
import { LOCAL_MACHINE, type MachineId, type SettingsBody } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;
const PLACE_MESSAGE = 'name and parent must be strings, and machine local or wsl:<distro>';
const WORKSPACE_MESSAGE = 'name must be a workspace name, path a string, and machine local or wsl:<distro>';

export interface NewWorkspaceRouteDeps {
  requireLive(res: Response): { runtime: Pick<Runtime, 'config'> } | undefined;
  folder: NewFolderDeps;
  /** The POST /settings chain: one writer of hive.config.json at a time. */
  queueSave(save: () => Promise<void>): Promise<void>;
  saveSettings(body: Partial<SettingsBody>, res: Response): Promise<void>;
  log: Pick<Logger, 'info' | 'warn'>;
}

const bad = (res: Response, error: string): void => { res.status(HTTP_BAD_REQUEST).json({ error }); };

// A machine the request may leave out; undefined for one that is not a machine
function queryMachine(raw: unknown): { machine?: MachineId } | undefined {
  if (raw === undefined) return {};
  const machine = machineQuery(raw);
  return machine === undefined ? undefined : { machine };
}

function placeFrom(raw: unknown): NewWorkspacePlace | undefined {
  const { name, parent, machine } = (raw ?? {}) as Record<string, unknown>;
  const at = queryMachine(machine);
  return typeof name === 'string' && typeof parent === 'string' && at !== undefined ? { name, parent, ...at } : undefined;
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
// Behind requireLive; a machine that cannot be reached is its 409, and any other failure a 500 whose words go to the log alone
const answering = (deps: NewWorkspaceRouteDeps, step: string, handler: Handler): Handler => async (req, res) => {
  if (!deps.requireLive(res)) return;
  try {
    await handler(req, res);
  } catch (err) {
    const refusal = unavailableRefusal(err, (err as { machine?: MachineId }).machine ?? LOCAL_MACHINE);
    if (refusal) return void res.status(refusal.status).json({ error: refusal.message, code: refusal.code, reason: refusal.reason });
    deps.log.warn(`new workspace ${step}: ${err instanceof Error ? err.constructor.name : typeof err}`); // never the message: it may carry a path
    res.status(HTTP_SERVER_ERROR).json({ error: `new workspace: ${step} failed` });
  }
};

async function folderStep(deps: NewWorkspaceRouteDeps, req: Request, res: Response): Promise<void> {
  const place = placeFrom(req.body);
  if (place === undefined) return bad(res, PLACE_MESSAGE);
  const answer = await createFolder(deps.folder, place);
  if ('path' in answer) {
    deps.log.info(`new workspace folder: created on ${answer.machine}`);
    return void res.json(answer);
  }
  const problems = 'problems' in answer ? answer.problems : [];
  deps.log.warn(`new workspace folder: refused on ${place.machine ?? 'local'} (${problems.map((p) => p.code).join(', ') || 'git'})`);
  res.status(HTTP_CONFLICT).json({ error: 'words' in answer ? answer.words : 'the folder cannot be created', code: 'folder_refused', problems });
}

// Step 2. The config is read on the queue, so a save that came first is kept; the same workspace again is a retry whose answer was lost
async function workspaceStep(deps: NewWorkspaceRouteDeps, req: Request, res: Response): Promise<void> {
  const { name, path, machine: sent } = (req.body ?? {}) as Record<string, unknown>;
  const machine = machineQuery(sent);
  if (typeof name !== 'string' || !WORKSPACE_NAME.test(name) || typeof path !== 'string' || machine === undefined) return bad(res, WORKSPACE_MESSAGE);
  await deps.queueSave(async () => {
    const live = deps.requireLive(res);
    if (!live) return;
    const { config } = live.runtime;
    const { paths } = deps.folder.machineFor({ machine });
    if (config.comb.workspaces.some((w) => w.name === name && w.machine === machine && samePath(w.path, path, paths))) return void res.json({ ok: true });
    await deps.saveSettings({ prefix: config.comb.prefix, workspaces: [...config.comb.workspaces, newWorkspaceRow({ name, path, machine }, config)] }, res);
    deps.log.info(`new workspace workspace: ${res.statusCode < 400 ? 'saved' : `refused (${res.statusCode})`} on ${machine}`);
  });
}

export function registerNewWorkspaceRoutes(app: Express, deps: NewWorkspaceRouteDeps): void {
  app.get('/new-workspace/check', answering(deps, 'check', async (req, res) => {
    const place = placeFrom(req.query);
    if (place === undefined) return bad(res, PLACE_MESSAGE);
    res.json(await checkFolder(deps.folder, place));
  }));
  app.post('/new-workspace/folder', answering(deps, 'folder', (req, res) => folderStep(deps, req, res)));
  app.post('/new-workspace/workspace', answering(deps, 'workspace', (req, res) => workspaceStep(deps, req, res)));
}
