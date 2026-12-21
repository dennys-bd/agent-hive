// The plugins view's items (#315): the catalogue's reads and the custom store's writes. A write answers what the screen shows next: the
// item, or the version it wrote. A refusal answers the store's own message and its code (#325: the update screen tells a stale token from an update that is gone); anything the disk throws is a 500 whose detail goes to
// hive.log only.
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { previewUpdate } from './custom-merge.js';
import { type CustomStore, MINE } from './custom-store.js';
import { isRefusal, type RefusalCode, refusal, type StoreRefusal } from './custom-versions.js';
import { readDismissed, writeDismissed } from './dismissed-store.js';
import { renderWorkspaceOf } from './fork.js';
import { HIVE_ORIGIN, type ItemSources, itemId } from './item-sources.js';
import { findItem, readCatalogueRead, readItem, readLintInput, type StageRef } from './items-catalogue.js';
import type { Logger } from './log.js';
import { definitionsOf, type Variable } from './template-variables.js';
import { type CatalogueItem, ITEM_KINDS, type LintInputRead, UPDATE_CHOICES, type VariableDefinition, type VariableValue, type Workspace } from './types.js';

const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;
export const ITEMS_ERROR_MESSAGE = 'the plugins store could not be read or written; see hive.log';
const STATUS: Record<RefusalCode, number> = {
  bad_name: HTTP_BAD_REQUEST,
  bad_path: HTTP_BAD_REQUEST,
  unknown_item: HTTP_NOT_FOUND,
  unknown_version: HTTP_NOT_FOUND,
  unknown_workspace: HTTP_NOT_FOUND,
  exists: HTTP_CONFLICT,
  name_taken: HTTP_CONFLICT,
  original_locked: HTTP_CONFLICT,
  in_use: HTTP_CONFLICT,
  no_update: HTTP_CONFLICT,
  stale: HTTP_CONFLICT,
  unresolved: HTTP_BAD_REQUEST,
};

const NEW_ITEM = z.object({ kind: z.enum(ITEM_KINDS), name: z.string(), origin: z.string().optional() });
const SAVE_FILE = z.object({ version: z.string().nullable(), path: z.string(), text: z.string(), from: z.string().optional() });
const DELETE_FILE = z.object({ version: z.string(), path: z.string() });
const NEW_VERSION = z.object({ name: z.string(), from: z.string() });
const RENAME = z.object({ name: z.string() });
const ASSIGN = z.object({ workspace: z.string(), version: z.string().nullable() });
const APPLY_UPDATE = z.object({ token: z.string(), choices: z.record(z.string(), z.enum(UPDATE_CHOICES)) });
/** The most keys one version keeps dismissed (#327): the editor sends its whole list with every dismissal. */
export const MAX_DISMISSED = 1000;
const MAX_KEY_LENGTH = 4096; // a key ends with its line's text, so it is as long as that line; past this a PUT is junk, not a template
const DISMISSED = z.object({ version: z.string().nullable(), keys: z.array(z.string().max(MAX_KEY_LENGTH)).max(MAX_DISMISSED) });

export interface PluginRouteDeps {
  requireLive(res: Response): { runtime: { config: { baseBranch?: string; gitlabHosts: string[]; variables: Record<string, VariableValue>; variableDefinitions: Record<string, VariableDefinition>; comb: { workspaces: readonly Pick<Workspace, 'name' | 'path' | 'variables' | 'fork' | 'baseBranch' | 'nestedRepos'>[]; flows: readonly { stages: readonly StageRef[] }[] } } } } | undefined;
  store: CustomStore;
  home: string;
  pluginSource: string;
  hive: readonly Variable[]; // the plugin's own definitions (#1262)
  log: Pick<Logger, 'error' | 'warn'>;
}
type Renders = Pick<LintInputRead, 'definitions' | 'variables' | 'globals' | 'builtIns'>;
type Handle = (req: Request, res: Response, sources: ItemSources, stages: readonly StageRef[], renders: Renders) => Promise<void>;

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const refuse = (res: Response, refused: StoreRefusal): void => void res.status(STATUS[refused.code]).json({ error: refused.message, code: refused.code });
const idOf = (req: Request): string => String(req.params.id);
const queryVersion = (req: Request): string | null => {
  const { version } = req.query;
  return typeof version === 'string' && version !== '' ? version : null;
};

// A body the schema refuses is a 400 naming its first field; names and paths are the store's to check
export function bodyOf<T>(schema: z.ZodType<T>, req: Request, res: Response): T | undefined {
  const parsed = schema.safeParse(req.body ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  res.status(HTTP_BAD_REQUEST).json({ error: `${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid'}` });
  return undefined;
}

function route(deps: PluginRouteDeps, handle: Handle) {
  return async (req: Request, res: Response): Promise<void> => {
    const current = deps.requireLive(res);
    if (!current) return;
    try {
      const { config } = current.runtime;
      const rendered = config.comb.workspaces.map((w) => renderWorkspaceOf(config, w, deps.hive));
      // #621, #742, #1262: what a render reads, by workspace name, from the one helper the plugin render uses
      const renders: Renders = {
        definitions: definitionsOf(deps.hive, config.variableDefinitions), globals: config.variables,
        variables: Object.fromEntries(rendered.map((w) => [w.name, w.variables])), builtIns: Object.fromEntries(rendered.map((w) => [w.name, w.builtIns])),
      };
      await handle(req, res, { home: deps.home, pluginSource: deps.pluginSource, workspaces: config.comb.workspaces }, config.comb.flows.flatMap((f) => f.stages), renders);
    } catch (err) {
      deps.log.error(`plugins: ${req.method} ${req.path} failed: ${errorMessage(err)}`);
      res.status(HTTP_SERVER_ERROR).json({ error: ITEMS_ERROR_MESSAGE });
    }
  };
}

async function answerRead(res: Response, sources: ItemSources, id: string, version: string | null): Promise<void> {
  const read = await readItem(sources, id, version);
  if (isRefusal(read)) return refuse(res, read);
  res.json(read);
}

// The item after a write; 204 once a revert took a user-created item's last version, and the item with it
async function answerItem(res: Response, sources: ItemSources, id: string): Promise<void> {
  const item = await findItem(sources, id);
  if (item === undefined) return void res.status(HTTP_NO_CONTENT).end();
  res.json(item);
}

function registerItemRoutes(app: Express, deps: PluginRouteDeps): void {
  app.get('/api/items', route(deps, async (_req, res, s, stages) => {
    res.json(await readCatalogueRead(s, stages));
  }));
  app.get('/api/items/:id', route(deps, async (req, res, s) => {
    await answerRead(res, s, idOf(req), queryVersion(req));
  }));
  app.post('/api/items', route(deps, async (req, res, s) => {
    const body = bodyOf(NEW_ITEM, req, res);
    if (!body) return;
    const done = await deps.store.createItem(body.kind, body.name, body.origin);
    if (isRefusal(done)) return refuse(res, done);
    res.status(HTTP_CREATED).json(await findItem(s, itemId({ origin: body.origin ?? HIVE_ORIGIN, name: body.name })));
  }));
}

function registerFileRoutes(app: Express, deps: PluginRouteDeps): void {
  app.put('/api/items/:id/files', route(deps, async (req, res, s) => {
    const body = bodyOf(SAVE_FILE, req, res);
    if (!body) return;
    const done = await deps.store.saveFile(idOf(req), body.version, body.path, body.text, body.from);
    if (isRefusal(done)) return refuse(res, done);
    await answerRead(res, s, idOf(req), body.version ?? MINE); // saving the original made `mine`
  }));
  app.delete('/api/items/:id/files', route(deps, async (req, res, s) => {
    const body = bodyOf(DELETE_FILE, req, res);
    if (!body) return;
    const done = await deps.store.deleteFile(idOf(req), body.version, body.path);
    if (isRefusal(done)) return refuse(res, done);
    await answerRead(res, s, idOf(req), body.version);
  }));
}

function registerVersionRoutes(app: Express, deps: PluginRouteDeps): void {
  app.post('/api/items/:id/versions', route(deps, async (req, res, s) => {
    const body = bodyOf(NEW_VERSION, req, res);
    if (!body) return;
    const done = await deps.store.createVersion(idOf(req), body.name, body.from);
    if (isRefusal(done)) return refuse(res, done);
    await answerRead(res, s, idOf(req), body.name);
  }));
  app.patch('/api/items/:id/versions/:version', route(deps, async (req, res, s) => {
    const body = bodyOf(RENAME, req, res);
    if (!body) return;
    const done = await deps.store.renameVersion(idOf(req), String(req.params.version), body.name);
    if (isRefusal(done)) return refuse(res, done);
    await answerItem(res, s, idOf(req));
  }));
  app.post('/api/items/:id/assign', route(deps, async (req, res, s) => {
    const body = bodyOf(ASSIGN, req, res);
    if (!body) return;
    const done = await deps.store.assign(idOf(req), body.workspace, body.version);
    if (isRefusal(done)) return refuse(res, done);
    await answerItem(res, s, idOf(req));
  }));
  app.delete('/api/items/:id/versions/:version', route(deps, async (req, res, s) => {
    const done = await deps.store.revert(idOf(req), String(req.params.version));
    if (isRefusal(done)) return refuse(res, done);
    await answerItem(res, s, idOf(req));
  }));
}

// The update of one version (#324): GET previews it and writes nothing; POST applies it and answers the version read, as every write does
function registerUpdateRoutes(app: Express, deps: PluginRouteDeps): void {
  app.get('/api/items/:id/versions/:version/update', route(deps, async (req, res, s) => {
    const preview = await previewUpdate(s, idOf(req), String(req.params.version), deps.log);
    if (isRefusal(preview)) return refuse(res, preview);
    res.json(preview);
  }));
  app.post('/api/items/:id/versions/:version/update', route(deps, async (req, res, s) => {
    const body = bodyOf(APPLY_UPDATE, req, res);
    if (!body) return;
    const version = String(req.params.version);
    const done = await deps.store.applyUpdate(idOf(req), version, body.token, body.choices);
    if (isRefusal(done)) return refuse(res, done);
    await answerRead(res, s, idOf(req), version);
  }));
}

// A dismissal's item and version (#327): the id is resolved first, so an unknown one is refused before anything is written and no folder is
// made for it; null is the original, which a user-created item does not have
async function dismissTarget(s: ItemSources, id: string, version: string | null): Promise<CatalogueItem | StoreRefusal> {
  const item = await findItem(s, id);
  if (item === undefined) return refusal('unknown_item', `no item ${id}`);
  const hasVersion = version === null ? !item.userCreated : item.versions.some((v) => v.name === version);
  return hasVersion ? item : refusal('unknown_version', version === null ? `${id} has no original` : `${id} has no version ${version}`);
}

// The editor's lint input and its dismissals (#327). A dismissal is not a file edit: the store's original_locked does not apply, and nothing
// renders from it, so it is not queued with the store's writes
function registerLintRoutes(app: Express, deps: PluginRouteDeps): void {
  app.get('/api/lint-input', route(deps, async (_req, res, s, _stages, renders) => {
    const read: LintInputRead = { ...(await readLintInput(s)), ...renders };
    res.json(read);
  }));
  app.get('/api/items/:id/dismissed', route(deps, async (req, res, s) => {
    const version = queryVersion(req);
    const item = await dismissTarget(s, idOf(req), version);
    if (isRefusal(item)) return refuse(res, item);
    res.json(await readDismissed(s.home, item, version, deps.log));
  }));
  app.put('/api/items/:id/dismissed', route(deps, async (req, res, s) => {
    const body = bodyOf(DISMISSED, req, res);
    if (!body) return;
    const item = await dismissTarget(s, idOf(req), body.version);
    if (isRefusal(item)) return refuse(res, item);
    res.json(await writeDismissed(s.home, item, body.version, body.keys, deps.log));
  }));
}

/** GET/POST /api/items and the custom store's writes (#315), behind the server's host, secret and x-hive-ui gates. */
export function registerPluginRoutes(app: Express, deps: PluginRouteDeps): void {
  registerItemRoutes(app, deps);
  registerFileRoutes(app, deps);
  registerVersionRoutes(app, deps);
  registerUpdateRoutes(app, deps);
  registerLintRoutes(app, deps);
}
