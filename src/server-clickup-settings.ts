import type { Express, Request, Response } from 'express';
import { clickupCredential } from './credentials.js';
import { type ClickupRouteDeps, isId as isTeamId } from './server-clickup.js';
import { answerSettingsError } from './source-errors.js';
import { clickupFetch } from './sources/clickup-fetch.js';
import { scopeColumns, scopeFilterOptions, spaceEntries, treeEntries } from './sources/clickup-options.js';
import { type ClickupCall, type ClickupScope, ID, scopeKey } from './sources/clickup-queries.js';
import { scopeOfKey } from './sources/clickup-scope.js';

// What the Settings form reads of a ClickUp source before it is saved (#1248). Registered beside the connection routes, outside requireLive:
// the first source is created in setup mode
const ROUTE = '/settings/clickup';
const HTTP_BAD_REQUEST = 400;

type Read = (call: ClickupCall) => Promise<unknown>;

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
// The transport is the only code that calls ClickUp, with the team's stored token
const callFor = (team: string, { env, fetch }: ClickupRouteDeps): ClickupCall =>
  (path, init = {}) => clickupFetch(path, init, { team, fetch, credential: () => clickupCredential(team, env) });

// clickupFetch's messages never carry the token or ClickUp's text, so the raw one goes to hive.log with the team's id
async function answerRead(res: Response, team: string, deps: ClickupRouteDeps, read: Read): Promise<void> {
  try {
    res.json(await read(callFor(team, deps)));
  } catch (err) {
    deps.log.warn(`clickup settings ${team}: ${errorMessage(err)}`);
    await answerSettingsError(err, 'clickup', res);
  }
}

// Each a 400 naming its parameter before any call: a bad value never reaches a URL. A repeated one comes as an array, which is no text
const refuse = (res: Response, error: 'invalid-team' | 'invalid-space' | 'invalid-scope'): undefined => {
  res.status(HTTP_BAD_REQUEST).json({ error });
  return undefined;
};
const teamOf = ({ query: { team } }: Request, res: Response): string | undefined => (isTeamId(team) ? team : refuse(res, 'invalid-team'));
const spaceOf = ({ query: { space } }: Request, res: Response): string | undefined =>
  (typeof space === 'string' && ID.test(space) ? space : refuse(res, 'invalid-space'));
const scopeParam = ({ query: { scope } }: Request, res: Response): ClickupScope | undefined =>
  (typeof scope === 'string' ? scopeOfKey(scope) : undefined) ?? refuse(res, 'invalid-scope');

async function spaces(req: Request, res: Response, deps: ClickupRouteDeps): Promise<void> {
  const team = teamOf(req, res);
  if (team !== undefined) await answerRead(res, team, deps, (call) => spaceEntries(call, team));
}

async function tree(req: Request, res: Response, deps: ClickupRouteDeps): Promise<void> {
  const team = teamOf(req, res);
  if (team === undefined) return;
  const space = spaceOf(req, res);
  if (space !== undefined) await answerRead(res, team, deps, (call) => treeEntries(call, space));
}

async function scopeRoute(req: Request, res: Response, deps: ClickupRouteDeps, read: (call: ClickupCall, team: string, scope: ClickupScope) => Promise<unknown>): Promise<void> {
  const team = teamOf(req, res);
  if (team === undefined) return;
  const scope = scopeParam(req, res);
  if (scope !== undefined) await answerRead(res, team, deps, (call) => read(call, team, scope));
}

/** The scope picker's routes (#1248), one Space at a time: a whole team would cost two requests per Space each time the picker opens. */
export function registerClickupSettingsRoutes(app: Express, deps: ClickupRouteDeps): void {
  app.get(`${ROUTE}/spaces`, (req: Request, res: Response) => spaces(req, res, deps));
  app.get(`${ROUTE}/tree`, (req: Request, res: Response) => tree(req, res, deps));
}

/** GET /settings/source-columns?type=clickup (#1248): the scope's statuses, each with its type, where the other types answer names alone. */
export const clickupColumns = (req: Request, res: Response, deps: ClickupRouteDeps): Promise<void> =>
  scopeRoute(req, res, deps, (call, _team, scope) => scopeColumns(call, scope));

/** GET /settings/filter-options?type=clickup (#1248), read live, so it works before the first sync. */
export const clickupFilterOptions = (req: Request, res: Response, deps: ClickupRouteDeps): Promise<void> =>
  scopeRoute(req, res, deps, async (call, team, scope) => {
    const options = await scopeFilterOptions(call, team, scope);
    if (options.fieldsIncomplete) deps.log.info(`clickup settings ${team}: ${scopeKey(scope)} has too many lists, so its fields were read from recent tasks`);
    return options;
  });
