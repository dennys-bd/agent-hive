// The variables' routes. GET, PUT and DELETE /api/variables (#1262) are Settings': a variable whole, saved in one write. The four value routes under them
// are the plugins view's and go with its form (Task 16 of #1262).
// The plugins view's workspace values (#621, decision 11): PUT sets one of a workspace's variables, DELETE removes it. Each runs on the POST
// /settings chain, writes hive.config.json through the server's own writer and re-renders that workspace's plugin folder and protocol files only.
// PUT and DELETE /variables/:name do the same for a global value (#1173) and re-render every workspace. The value is
// not checked against the templates that read it: the lint shows where one cannot take it (decision 6).
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { renderWorkspaceOf } from './fork.js';
import type { Logger } from './log.js';
import type { MemoryStore } from './memory.js';
import type { PassageStore } from './passage-store.js';
import type { PluginRender } from './plugin-render.js';
import { writeMemoryProtocols } from './server-memory.js';
import { bodyOf } from './server-plugins.js';
import { BUILT_INS, isVariableName } from './template.js';
import { definitionsOf, type Variable } from './template-variables.js';
import type { Config, VariableDefinition, VariablesRead, VariableValue, Workspace } from './types.js';
import { removalRefusal, saveRefusal, type VariableRefusal, withoutVariable, withVariable } from './variable-save.js';
import { readUses } from './variable-uses.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
export const WORKSPACE_MESSAGE = 'workspace: no such workspace';
export const NAME_MESSAGE = `name: a variable name is a letter or _ followed by letters, digits or _, and never a built-in: ${BUILT_INS.join(', ')}`;
export const SAVE_MESSAGE = 'hive.config.json could not be written; see hive.log';
const READ_MESSAGE = 'the variables could not be read; see hive.log';
const VALUE = z.object({ value: z.union([z.string(), z.number().int(), z.boolean(), z.null()]) });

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

// A new map with `name` set, or without it when value is undefined. fromEntries, never an assignment by key: a name like __proto__ stays an
// own entry
function withValue(variables: Record<string, VariableValue>, name: string, value: VariableValue | undefined): Record<string, VariableValue> {
  const rest = Object.entries(variables).filter(([key]) => key !== name);
  return Object.fromEntries(value === undefined ? rest : [...rest, [name, value]]);
}

// The workspace is read on the chain, not at arrival: a Settings save queued first may have renamed or removed it
async function write(deps: VariableRouteDeps, req: Request, res: Response, value: VariableValue | undefined): Promise<void> {
  const name = String(req.params.name);
  if (!isVariableName(name)) return void res.status(HTTP_BAD_REQUEST).json({ error: NAME_MESSAGE });
  await deps.queueSave(async () => {
    const live = deps.requireLive(res);
    if (!live) return;
    const { config } = live.runtime;
    const workspace = String(req.params.workspace);
    const target = config.comb.workspaces.find((w) => w.name === workspace);
    if (target === undefined) return void res.status(HTTP_BAD_REQUEST).json({ error: WORKSPACE_MESSAGE });
    const variables = withValue(target.variables, name, value);
    const saved: Workspace = { ...target, variables };
    const next: Config = { ...config, comb: { ...config.comb, workspaces: config.comb.workspaces.map((w) => (w === target ? saved : w)) } };
    try {
      await deps.saveConfig(next);
    } catch (err) {
      deps.log.error(`variables ${workspace}: hive.config.json not written (${errorName(err)})`);
      return void res.status(HTTP_SERVER_ERROR).json({ error: SAVE_MESSAGE });
    }
    await deps.plugin.write(next, [workspace]); // never rejects: a failed render is the render's to log
    await writeMemoryProtocols(deps.memory, { ...next, comb: { ...next.comb, workspaces: [saved] } }, deps.log); // nor this one: it logs
    res.json({ variables });
  });
}

// #1173: a global value, read by every workspace with no value of its own, so every workspace's plugin folder and protocol files re-render
async function writeGlobal(deps: VariableRouteDeps, req: Request, res: Response, value: VariableValue | undefined): Promise<void> {
  const name = String(req.params.name);
  if (!isVariableName(name)) return void res.status(HTTP_BAD_REQUEST).json({ error: NAME_MESSAGE });
  await deps.queueSave(async () => {
    const live = deps.requireLive(res);
    if (!live) return;
    const { config } = live.runtime;
    const variables = withValue(config.variables, name, value);
    const next: Config = { ...config, variables };
    try {
      await deps.saveConfig(next);
    } catch (err) {
      deps.log.error(`variables (global): hive.config.json not written (${errorName(err)})`);
      return void res.status(HTTP_SERVER_ERROR).json({ error: SAVE_MESSAGE });
    }
    await deps.plugin.write(next); // never rejects; no filter: every workspace reads the global values
    await writeMemoryProtocols(deps.memory, next, deps.log); // nor this one: it logs
    res.json({ variables });
  });
}

const VALUE_OF = z.union([z.string(), z.number().int(), z.boolean(), z.null()]);
// The definition is checked by saveRefusal, whose answer names the field in the words Settings shows
const BODY = z.object({ create: z.boolean().optional(), definition: z.custom<VariableDefinition>().optional(), global: VALUE_OF.optional(), workspaces: z.record(z.string(), VALUE_OF) });

async function readAll(deps: VariableRouteDeps, config: Config): Promise<VariablesRead> {
  const rendered = config.comb.workspaces.map((w) => renderWorkspaceOf(config, w));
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

function registerWholeRoutes(app: Express, deps: VariableRouteDeps): void {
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

/** PUT and DELETE /workspaces/:workspace/variables/:name (#621), and PUT and DELETE /variables/:name (#1173, every workspace re-rendered), behind the server's host, secret and x-hive-ui gates. */
export function registerVariableRoutes(app: Express, deps: VariableRouteDeps): void {
  registerWholeRoutes(app, deps);
  app.put('/workspaces/:workspace/variables/:name', async (req: Request, res: Response) => {
    if (!deps.requireLive(res)) return;
    const body = bodyOf(VALUE, req, res);
    if (body) await write(deps, req, res, body.value);
  });
  app.delete('/workspaces/:workspace/variables/:name', async (req: Request, res: Response) => {
    if (deps.requireLive(res)) await write(deps, req, res, undefined);
  });
  app.put('/variables/:name', async (req: Request, res: Response) => {
    if (!deps.requireLive(res)) return;
    const body = bodyOf(VALUE, req, res);
    if (body) await writeGlobal(deps, req, res, body.value);
  });
  app.delete('/variables/:name', async (req: Request, res: Response) => {
    if (deps.requireLive(res)) await writeGlobal(deps, req, res, undefined);
  });
}
