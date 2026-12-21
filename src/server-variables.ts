// The variables' routes (#1262), Settings': GET reads every variable whole, PUT saves one and DELETE removes it, each in one write. A write runs
// on the POST /settings chain, writes hive.config.json through the server's own writer and renders every workspace again.
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { renderWorkspaceOf } from './fork.js';
import type { Logger } from './log.js';
import type { MemoryStore } from './memory.js';
import type { PassageStore } from './passage-store.js';
import type { PluginRender } from './plugin-render.js';
import { writeMemoryProtocols } from './server-memory.js';
import { bodyOf } from './server-plugins.js';
import { definitionsOf, type Variable } from './template-variables.js';
import type { Config, VariableDefinition, VariablesRead } from './types.js';
import { removalRefusal, saveRefusal, type VariableRefusal, withoutVariable, withVariable } from './variable-save.js';
import { readUses } from './variable-uses.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
export const WORKSPACE_MESSAGE = 'workspace: no such workspace';
export const SAVE_MESSAGE = 'hive.config.json could not be written; see hive.log';
const READ_MESSAGE = 'the variables could not be read; see hive.log';

export interface VariableRouteDeps {
  requireLive(res: Response): { runtime: { config: Config } } | undefined;
  /** Runs `save` on the POST /settings chain, after every save already queued: one writer of hive.config.json at a time. */
  queueSave(save: () => Promise<void>): Promise<void>;
  saveConfig(config: Config): Promise<void>; // writes hive.config.json as POST /settings does, and makes it the live config
  plugin: Pick<PluginRender, 'write'>;
  memory: Pick<MemoryStore, 'writeProtocol'>; // the protocol passages render with the workspace's values (protocolRenderer's valuesOf)
  log: Pick<Logger, 'error'>;
  home: string;
  pluginSource: string;
  hive: readonly Variable[]; // the plugin's own definitions (#1262)
  passages: Pick<PassageStore, 'list'>;
}

// The class only: an fs error's message holds the home's path
const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

const VALUE_OF = z.union([z.string(), z.number().int(), z.boolean(), z.null()]);
// The definition is checked by saveRefusal, whose answer names the field in the words Settings shows
const BODY = z.object({ create: z.boolean().optional(), definition: z.custom<VariableDefinition>().optional(), global: VALUE_OF.optional(), workspaces: z.record(z.string(), VALUE_OF) });

async function readAll(deps: VariableRouteDeps, config: Config): Promise<VariablesRead> {
  const rendered = config.comb.workspaces.map((w) => renderWorkspaceOf(config, w, deps.hive));
  return {
    definitions: definitionsOf(deps.hive, config.variableDefinitions),
    uses: await readUses({ home: deps.home, pluginSource: deps.pluginSource, workspaces: config.comb.workspaces }, deps.passages),
    variables: Object.fromEntries(rendered.map((w) => [w.name, w.variables])), globals: config.variables,
    builtIns: Object.fromEntries(rendered.map((w) => [w.name, w.builtIns])),
  };
}

// On the settings chain, from the config live then: the refusal is read against what the write changes. Every workspace's plugin folder and
// protocol files render again, since any of them may read the variable
async function change(deps: VariableRouteDeps, res: Response, name: string, refused: (config: Config) => VariableRefusal | undefined, next: (config: Config) => Config): Promise<void> {
  await deps.queueSave(async () => {
    const live = deps.requireLive(res);
    if (!live) return;
    const refusal = refused(live.runtime.config);
    if (refusal !== undefined) return void res.status(HTTP_BAD_REQUEST).json(refusal);
    const config = next(live.runtime.config);
    try {
      await deps.saveConfig(config);
    } catch (err) {
      deps.log.error(`variables ${name}: hive.config.json not written (${errorName(err)})`);
      return void res.status(HTTP_SERVER_ERROR).json({ error: SAVE_MESSAGE });
    }
    await deps.plugin.write(config); // never rejects: a failed render is the render's to log
    await writeMemoryProtocols(deps.memory, config, deps.log); // nor this one
    res.json({ ok: true });
  });
}

/** GET /api/variables, PUT and DELETE /api/variables/:name (#1262), behind the server's host, secret and x-hive-ui gates. */
export function registerVariableRoutes(app: Express, deps: VariableRouteDeps): void {
  app.get('/api/variables', async (_req: Request, res: Response) => {
    const live = deps.requireLive(res);
    if (!live) return;
    try {
      res.json(await readAll(deps, live.runtime.config));
    } catch (err) {
      deps.log.error(`variables: not read (${errorName(err)})`);
      res.status(HTTP_SERVER_ERROR).json({ error: READ_MESSAGE });
    }
  });
  app.put('/api/variables/:name', async (req: Request, res: Response) => {
    if (!deps.requireLive(res)) return;
    const body = bodyOf(BODY, req, res);
    const name = String(req.params.name);
    if (body) await change(deps, res, name, (config) => saveRefusal(config, deps.hive, name, body), (config) => withVariable(config, name, body));
  });
  app.delete('/api/variables/:name', async (req: Request, res: Response) => {
    if (!deps.requireLive(res)) return;
    const name = String(req.params.name);
    await change(deps, res, name, (config) => removalRefusal(config, deps.hive, name), (config) => withoutVariable(config, name));
  });
}
