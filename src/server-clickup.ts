import type { Express, Request, Response } from 'express';
import { type ClickupCredential, readCredentials, removeClickupCredential, updateClickupCredentials } from './credentials.js';
import { TOKEN_CHARS } from './github-token.js';
import type { Logger } from './log.js';
import { isNotConnected } from './source-errors.js';
import { clickupFetch } from './sources/clickup-fetch.js';
import type { ClickupConnectError, ClickupTeamStatus } from './types.js';

const TEAMS_ROUTE = '/settings/clickup/teams';
const USER_PATH = '/v2/user';
const TEAM_PATH = '/v2/team';
const HTTP_BAD_REQUEST = 400;
const HTTP_NO_CONTENT = 204;
const HTTP_SERVER_ERROR = 500;
const ID = /^\d{1,20}$/; // a team id becomes an object key, a URL segment and a log line, so only digits pass
export const CLICKUP_TEAM_MESSAGE = 'team must be a ClickUp workspace id'; // the form always sends one, so this gets no copy of its own
export const CLICKUP_SAVE_MESSAGE = 'clickup workspaces not saved';
export const CLICKUP_REMOVE_MESSAGE = 'clickup workspace not removed';

export interface ClickupRouteDeps {
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  env?: NodeJS.ProcessEnv; // the config home credentials.json lives in; tests pass a temp XDG_CONFIG_HOME
  fetch?: typeof fetch; // the tests' fake ClickUp
}

interface Team { id: string; name: string }
interface User { id: string; name: string }
type Read<T> = { ok: true; value: T } | { ok: false; error: Exclude<ClickupConnectError, 'no-team'> };
type Stored = Record<string, ClickupCredential>;

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const byName = (a: ClickupTeamStatus, b: ClickupTeamStatus): number => a.teamName.localeCompare(b.teamName, 'en') || a.team.localeCompare(b.team, 'en');

// Both bodies are untrusted: one that does not read is no answer at all
function userOf(body: unknown): User | undefined {
  const user = isRecord(body) ? body.user : undefined;
  if (!isRecord(user)) return undefined;
  const id = typeof user.id === 'number' && Number.isSafeInteger(user.id) ? String(user.id) : user.id;
  if (!isId(id)) return undefined;
  return { id, name: typeof user.username === 'string' && user.username.trim() !== '' ? user.username : id };
}

function teamOf(raw: unknown): Team | undefined {
  if (!isRecord(raw) || !isId(raw.id) || typeof raw.name !== 'string') return undefined;
  return { id: raw.id, name: raw.name.trim() === '' ? raw.id : raw.name };
}

// One malformed team fails the whole answer: dropping it would show that team as no-access
function teamsOf(body: unknown): Team[] | undefined {
  const raw = isRecord(body) ? body.teams : undefined;
  if (!Array.isArray(raw)) return undefined;
  const teams = (raw as unknown[]).map(teamOf).filter((team) => team !== undefined);
  return teams.length === raw.length ? teams : undefined;
}

// clickupFetch's messages never carry the token or ClickUp's text, so the raw one may go to hive.log. Refused only when the token itself is:
// any other failure, a 429 and OAUTH_027 included, can come with a token that works
async function read<T>(path: string, label: string, token: string, parse: (body: unknown) => T | undefined, { log, fetch }: ClickupRouteDeps): Promise<Read<T>> {
  try {
    const value = parse(await clickupFetch(path, {}, { fetch, credential: async () => ({ token }) }));
    if (value !== undefined) return { ok: true, value };
    log.warn(`clickup ${path} (${label}): unexpected body`);
    return { ok: false, error: 'unreachable' };
  } catch (err) {
    log.warn(`clickup ${path} (${label}): ${errorMessage(err)}`);
    return { ok: false, error: isNotConnected(err) ? 'refused' : 'unreachable' };
  }
}

// A connect takes every team the token reaches. A reconnect takes its own and the stored ones of the same user, whose token a regenerated one
// revoked; never one the user disconnected, nor another user's
const teamsToSave = (reached: readonly Team[], stored: Stored, userId: string, target: string | undefined): Team[] =>
  reached.filter(({ id }) => target === undefined || id === target || stored[id]?.userId === userId);

async function save(token: string, user: User, reached: readonly Team[], target: string | undefined, env?: NodeJS.ProcessEnv): Promise<ClickupTeamStatus[]> {
  let saved: Team[] = [];
  await updateClickupCredentials((stored) => {
    saved = teamsToSave(reached, stored, user.id, target);
    return { ...stored, ...Object.fromEntries(saved.map((team) => [team.id, { token, userId: user.id, name: user.name, teamName: team.name }])) };
  }, env);
  return saved.map((team): ClickupTeamStatus => ({ team: team.id, teamName: team.name, name: user.name, state: 'connected' })).sort(byName);
}

async function connect(req: Request, res: Response, deps: ClickupRouteDeps): Promise<void> {
  const body: unknown = req.body;
  const fields: Record<string, unknown> = isRecord(body) ? body : {};
  const team = isId(fields.team) ? fields.team : undefined;
  if (fields.team !== undefined && team === undefined) return void res.status(HTTP_BAD_REQUEST).json({ error: CLICKUP_TEAM_MESSAGE });
  const label = team ?? 'new';
  const refuse = (error: ClickupConnectError): void => {
    deps.log.warn(`clickup connect refused (${label}): ${error}`);
    res.status(HTTP_BAD_REQUEST).json({ error });
  };
  const token = typeof fields.token === 'string' ? fields.token.trim() : '';
  if (!TOKEN_CHARS.test(token)) return refuse('refused'); // clickupFetch throws a plain error for it, which would read as unreachable
  const [user, teams] = await Promise.all([read(USER_PATH, label, token, userOf, deps), read(TEAM_PATH, label, token, teamsOf, deps)]);
  if (!user.ok || !teams.ok) return refuse([user, teams].some((r) => !r.ok && r.error === 'refused') ? 'refused' : 'unreachable');
  const reached = teams.value;
  if (team === undefined ? reached.length === 0 : !reached.some(({ id }) => id === team)) return refuse('no-team');
  try {
    const saved = await save(token, user.value, reached, team, deps.env);
    deps.log.info(`clickup workspaces connected: ${saved.map((s) => s.team).join(', ')}`);
    res.json(saved);
  } catch (err) {
    deps.log.error(`clickup workspaces not saved: ${errorMessage(err)}`);
    res.status(HTTP_SERVER_ERROR).json({ error: CLICKUP_SAVE_MESSAGE });
  }
}

function statusOf(team: string, { teamName, name }: ClickupCredential, teams: Read<Team[]> | undefined): ClickupTeamStatus {
  if (teams === undefined || !teams.ok) return { team, teamName, name, state: teams?.error ?? 'unreachable' };
  const live = teams.value.find(({ id }) => id === team);
  return live === undefined ? { team, teamName, name, state: 'no-access' } : { team, teamName: live.name, name, state: 'connected' };
}

// A name read with a token is stored only while the entry still holds that token: a reconnect or a disconnect made meanwhile wins. A failed
// write never fails the listing, which already carries the new name
async function renewNames(stored: Stored, statuses: readonly ClickupTeamStatus[], { log, env }: ClickupRouteDeps): Promise<void> {
  const renamed = statuses.filter(({ team, teamName, state }) => state === 'connected' && teamName !== stored[team]?.teamName);
  if (renamed.length === 0) return;
  try {
    await updateClickupCredentials((current) => {
      const fresh = renamed.flatMap(({ team, teamName }) => {
        const entry = current[team];
        return entry !== undefined && entry.token === stored[team]?.token ? [[team, { ...entry, teamName }] as const] : [];
      });
      return fresh.length === 0 ? undefined : { ...current, ...Object.fromEntries(fresh) };
    }, env);
  } catch (err) {
    log.error(`clickup workspace names not renewed (${renamed.map((s) => s.team).join(', ')}): ${errorMessage(err)}`);
  }
}

// One call per distinct token, since ClickUp limits by token and the answer covers all its teams. read never rejects, so one token's failure
// is its own teams' state, never the request's
async function listTeams(res: Response, deps: ClickupRouteDeps): Promise<void> {
  const { clickup: stored = {} } = await readCredentials(deps.env);
  const entries = Object.entries(stored);
  const tokens = [...new Set(entries.map(([, { token }]) => token))];
  const labelOf = (token: string): string => entries.filter(([, entry]) => entry.token === token).map(([team]) => team).join(', ');
  const reads = new Map(await Promise.all(tokens.map(async (token) => [token, await read(TEAM_PATH, labelOf(token), token, teamsOf, deps)] as const)));
  const statuses = entries.map(([team, entry]) => statusOf(team, entry, reads.get(entry.token)));
  await renewNames(stored, statuses, deps);
  res.json([...statuses].sort(byName));
}

// A team that is not stored is a 204 too: the answer is the same "not connected". What is no id is never stored, and never logged
async function disconnect(req: Request<{ team: string }>, res: Response, { log, env }: ClickupRouteDeps): Promise<void> {
  const { team } = req.params;
  if (!isId(team)) return void res.status(HTTP_NO_CONTENT).end();
  try {
    await removeClickupCredential(team, env);
  } catch (err) {
    log.error(`clickup workspace ${team} not removed: ${errorMessage(err)}`);
    return void res.status(HTTP_SERVER_ERROR).json({ error: CLICKUP_REMOVE_MESSAGE });
  }
  log.info(`clickup workspace disconnected: ${team}`);
  res.status(HTTP_NO_CONTENT).end();
}

/** The ClickUp workspaces of Settings › connections (#1243). Registered beside the Jira sites, outside requireLive, so they answer in setup
 * mode, where the first source is created. A log line carries team ids, never the token or a name. */
export function registerClickupRoutes(app: Express, deps: ClickupRouteDeps): void {
  app.get(TEAMS_ROUTE, (_req: Request, res: Response) => listTeams(res, deps));
  app.post(TEAMS_ROUTE, (req: Request, res: Response) => connect(req, res, deps));
  app.delete(`${TEAMS_ROUTE}/:team`, (req: Request<{ team: string }>, res: Response) => disconnect(req, res, deps));
}
