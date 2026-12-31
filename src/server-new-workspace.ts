// A new empty workspace (#1400): one route per step, called in order by the page, and the reads of its dialog. The server keeps nothing between
// two steps. No GET here wakes a stopped distro or waits for a Node.
import type { Express, Request, Response } from 'express';
import { machineQuery } from './config-machines.js';
import type { Logger } from './log.js';
import type { Machine } from './machine.js';
import { unavailableRefusal, waitRefusal } from './machines.js';
import { accountCall, AccountGoneError, listAccounts, type RemoteAccountDeps } from './new-workspace-accounts.js';
import { checkFolder, createFolder, type NewFolderDeps } from './new-workspace-folder.js';
import { createRemote, isTaken, listOwners, loginFailure, pushFirst, type RemoteAnswer, type RemoteCall } from './new-workspace-remote.js';
import { newWorkspaceRow } from './new-workspace-row.js';
import { type NewRemote, type NewWorkspacePlace, type RemoteAccount, REPOSITORY_NAME } from './new-workspace-types.js';
import { hostKind, remoteRepository } from './repo-host.js';
import { samePath } from './same-path.js';
import type { Refusal } from './server-tasks.js';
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
  remote: RemoteAccountDeps;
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

const HTTP_NOT_FOUND = 404;
const REMOTE_MESSAGE = 'the account, the owner or the repository is malformed';
const LOGIN = /^[A-Za-z0-9_][\w.-]*$/; // what either host takes as a login; it ends up in an argv

function accountFrom(raw: unknown, hosts: readonly string[]): RemoteAccount | undefined {
  const { host, login, from } = (raw ?? {}) as Record<string, unknown>;
  if (typeof host !== 'string' || host !== host.toLowerCase() || hostKind(host, hosts) === undefined) return undefined;
  return typeof login === 'string' && LOGIN.test(login) && (from === 'hive' || from === 'machine') ? { host, login, from } : undefined;
}

type Target = Omit<NewRemote, 'isPrivate'>;
// The owner and the name must read back as themselves from the address they make, so neither can name another repository or another host
function targetFrom(raw: unknown, owner: unknown, repository: unknown, hosts: readonly string[]): Target | undefined {
  const account = accountFrom(raw, hosts);
  if (account === undefined || typeof owner !== 'string' || typeof repository !== 'string' || !REPOSITORY_NAME.test(repository)) return undefined;
  const read = remoteRepository(`https://${account.host}/${owner}/${repository}.git`, hosts);
  return read?.host === account.host && read.repository === `${owner}/${repository}` ? { account, owner, repository } : undefined;
}

const sendRefusal = (res: Response, { status, message, code, reason }: Refusal): void => { res.status(status).json({ error: message, code, reason }); };

const callOf = async (deps: NewWorkspaceRouteDeps, account: RemoteAccount, machine: Machine): Promise<RemoteCall> =>
  ({ ...(await accountCall(deps.remote, account, machine)), gitlabHosts: deps.remote.gitlabHosts() });

async function accountsRead(deps: NewWorkspaceRouteDeps, req: Request, res: Response): Promise<void> {
  const at = queryMachine(req.query.machine);
  if (at === undefined) return bad(res, PLACE_MESSAGE);
  const id = at.machine ?? LOCAL_MACHINE;
  const refusal = await deps.folder.refusalOf(id);
  res.json(await listAccounts(deps.remote, deps.folder.machineFor({ machine: id }), refusal === undefined));
}

// owners and repository: one read of the host as the account, on a machine that is up
async function hostRead(deps: NewWorkspaceRouteDeps, req: Request, res: Response, account: RemoteAccount | undefined, read: (call: RemoteCall) => Promise<object>): Promise<void> {
  const at = queryMachine(req.query.machine);
  if (at === undefined || account === undefined) return bad(res, REMOTE_MESSAGE);
  const id = at.machine ?? LOCAL_MACHINE;
  const refusal = await deps.folder.refusalOf(id);
  if (refusal) return sendRefusal(res, refusal);
  res.json(await read(await callOf(deps, account, deps.folder.machineFor({ machine: id }))));
}

type Step = (call: RemoteCall, remote: NewRemote, path: string) => Promise<RemoteAnswer>;
// Steps 3 and 4: the folder and the machine are the saved workspace's, never the request's
async function remoteStep(deps: NewWorkspaceRouteDeps, step: 'remote' | 'push', req: Request, res: Response, run: Step): Promise<void> {
  const { workspace: name, remote: raw } = (req.body ?? {}) as { workspace?: unknown; remote?: Record<string, unknown> | null };
  const target = targetFrom(raw?.account, raw?.owner, raw?.repository, deps.remote.gitlabHosts());
  const isPrivate = raw?.isPrivate;
  if (target === undefined || typeof isPrivate !== 'boolean') return bad(res, REMOTE_MESSAGE);
  const workspace = deps.folder.workspaces().find((w) => w.name === name);
  if (workspace === undefined) return void res.status(HTTP_NOT_FOUND).json({ error: 'no such workspace' });
  const machine = deps.folder.machineFor(workspace);
  const refusal = (await deps.folder.refusalOf(workspace.machine)) ?? (await waitRefusal(machine, workspace.path));
  if (refusal) return sendRefusal(res, refusal);
  const answer = await callOf(deps, target.account, machine).then(async (call) => {
    const failure = await loginFailure(call, target.account);
    return failure === undefined ? run(call, { ...target, isPrivate }, workspace.path) : { failure };
  }).catch((err: unknown): RemoteAnswer => {
    if (err instanceof AccountGoneError) return { failure: { code: 'account_gone' } };
    throw err;
  });
  const where = `${workspace.machine}, ${target.account.host}`;
  if ('url' in answer) {
    deps.log.info(`new workspace ${step}: done on ${where}`);
    return void res.json(answer);
  }
  deps.log.warn(`new workspace ${step}: refused on ${where} (${answer.failure.code})`);
  res.status(HTTP_CONFLICT).json({ error: `the ${step} step failed`, code: 'remote_refused', failure: answer.failure });
}

function registerRemoteRoutes(app: Express, deps: NewWorkspaceRouteDeps): void {
  const hosts = (): readonly string[] => deps.remote.gitlabHosts();
  app.get('/new-workspace/accounts', answering(deps, 'accounts', (req, res) => accountsRead(deps, req, res)));
  app.get('/new-workspace/owners', answering(deps, 'owners', (req, res) => {
    const account = accountFrom(req.query, hosts());
    return hostRead(deps, req, res, account, async (call) => ({ owners: account === undefined ? [] : await listOwners(call, account) }));
  }));
  app.get('/new-workspace/repository', answering(deps, 'repository', (req, res) => {
    const target = targetFrom(req.query, req.query.owner, req.query.name, hosts());
    return hostRead(deps, req, res, target?.account, async (call) => ({ isTaken: target !== undefined && (await isTaken(call, target)) }));
  }));
  app.post('/new-workspace/remote', answering(deps, 'remote', (req, res) => {
    const canAdopt = (req.body as { adopt?: unknown } | undefined)?.adopt === true;
    return remoteStep(deps, 'remote', req, res, (call, remote) => createRemote(call, remote, canAdopt));
  }));
  app.post('/new-workspace/push', answering(deps, 'push', (req, res) => remoteStep(deps, 'push', req, res, (call, remote, path) => pushFirst(call, remote, path))));
}

export function registerNewWorkspaceRoutes(app: Express, deps: NewWorkspaceRouteDeps): void {
  app.get('/new-workspace/check', answering(deps, 'check', async (req, res) => {
    const place = placeFrom(req.query);
    if (place === undefined) return bad(res, PLACE_MESSAGE);
    res.json(await checkFolder(deps.folder, place));
  }));
  app.post('/new-workspace/folder', answering(deps, 'folder', (req, res) => folderStep(deps, req, res)));
  app.post('/new-workspace/workspace', answering(deps, 'workspace', (req, res) => workspaceStep(deps, req, res)));
  registerRemoteRoutes(app, deps);
}
