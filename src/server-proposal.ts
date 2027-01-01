// A proposal's routes (#1408): every workspace's in one summary, one workspace's as the page shows it, and the user's apply and discard, on the
// POST /settings chain. The store sends the state stream's event, once per change; nothing here does.
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { workspaceByName } from './config.js';
import type { Logger } from './log.js';
import { errorName } from './memory.js';
import { planApply } from './proposal-apply.js';
import { ITEMS_MAX } from './proposal-items.js';
import type { ProposalStore } from './proposal-store.js';
import { type ProposalContext, shown } from './proposal.js';
import { bodyOf } from './server-plugins.js';
import { type Refusal, refuse } from './server-tasks.js';
import { SAVE_MESSAGE } from './server-variables.js';
import type { Config, ProposalFile, ProposalSummary, State } from './types.js';

const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const UNKNOWN: Refusal = { status: HTTP_NOT_FOUND, code: 'unknown_workspace', message: 'unknown workspace' };
const FAILED: Refusal = { status: HTTP_SERVER_ERROR, code: 'proposal_failed', message: 'the proposal could not be read or changed; see hive.log' };
const HTTP_CONFLICT = 409;
const STALE: Refusal = { status: HTTP_CONFLICT, code: 'stale_proposal', message: 'the proposal is no longer the pending one' };
const NOT_WRITTEN: Refusal = { status: HTTP_SERVER_ERROR, code: 'not_written', message: SAVE_MESSAGE };
const NOT_ACTIVATED: Refusal = {
  status: HTTP_SERVER_ERROR, code: 'not_activated', message: 'the settings were saved, but the Hive could not start using all of them; see hive.log',
};
const ID = z.string().min(1);
const APPLY = z.strictObject({ id: ID, items: z.array(ID).min(1).max(ITEMS_MAX) });
const DISCARD = z.strictObject({ id: ID });

export interface ProposalRouteDeps extends Pick<ProposalContext, 'hive' | 'machineFor' | 'isStopped'> {
  requireLive(res: Response): { state: State; runtime: { config: Config } } | undefined;
  /** Runs `save` on the POST /settings chain, after every save already queued: one writer of hive.config.json at a time. */
  queueSave(save: () => Promise<void>): Promise<void>;
  writeConfig(config: Config): Promise<void>; // the file alone
  activate(config: Config): Promise<void>; // what a Settings save runs after the file; the live config is then this very object
  proposals: Pick<ProposalStore, 'read' | 'markApplied' | 'discard'>;
  log: Pick<Logger, 'error'>;
}

// The class only: a message may quote the file, whose lines are the user's shell
const logged = (deps: ProposalRouteDeps, workspace: string, what: string, err: unknown): void => deps.log.error(`proposal ${workspace}: ${what} (${errorName(err)})`);

const contextOf = ({ hive, machineFor, isStopped }: ProposalRouteDeps, live: { state: State; runtime: { config: Config } }, workspace: string): ProposalContext =>
  ({ live: { config: live.runtime.config, state: live.state }, workspace, hive, machineFor, isStopped });

// Runs `job` for a workspace the live config has, and answers what it throws. Never rejects, so it can be a link of the settings chain
async function onWorkspace(deps: ProposalRouteDeps, req: Request, res: Response, what: string, job: (context: ProposalContext) => Promise<void>): Promise<void> {
  const live = deps.requireLive(res);
  if (!live) return;
  const name = String(req.params.name);
  if (workspaceByName(live.runtime.config, name) === undefined) return refuse(res, UNKNOWN);
  try {
    await job(contextOf(deps, live, name));
  } catch (err) {
    logged(deps, name, `${what} failed`, err);
    refuse(res, FAILED);
  }
}

function summaryOf(workspace: string, { asked, proposal }: ProposalFile): ProposalSummary {
  const quiet = { workspace, ...(asked === undefined ? {} : { asked }) };
  if (proposal === undefined) return quiet;
  const { id, at, session, items } = proposal;
  const left = items.filter((item) => !item.applied);
  const kinds = [...new Set(left.map((item) => item.kind))];
  return { ...quiet, proposal: { id, at, session, left: left.length, applied: items.length - left.length, kinds } };
}

// One file that cannot be read must not blank every row
const readSummary = (deps: ProposalRouteDeps, workspace: string): Promise<ProposalSummary> =>
  deps.proposals.read(workspace).then((file) => summaryOf(workspace, file), (err: unknown) => {
    logged(deps, workspace, 'summary not read', err);
    return { workspace };
  });

// Whether `job` finished; a failure is logged
async function isDone(deps: ProposalRouteDeps, workspace: string, failure: string, job: () => Promise<unknown>): Promise<boolean> {
  try {
    await job();
    return true;
  } catch (err) {
    logged(deps, workspace, `apply: ${failure}`, err);
    return false;
  }
}

// The file, the activation, the marks. A new command that is live but not marked would read as taken on a retry, so what is live is marked even
// when the activation failed after it; items that cannot be marked stay pending, and the settings are saved all the same
async function save(deps: ProposalRouteDeps, res: Response, workspace: string, config: Config, { id, items }: z.infer<typeof APPLY>): Promise<void> {
  if (!(await isDone(deps, workspace, 'hive.config.json not written', () => deps.writeConfig(config)))) return refuse(res, NOT_WRITTEN);
  const isActivated = await isDone(deps, workspace, 'settings saved, not activated', () => deps.activate(config));
  if (isActivated || deps.requireLive(res)?.runtime.config === config) {
    await isDone(deps, workspace, 'items not marked', () => deps.proposals.markApplied(workspace, id, items));
  }
  if (!isActivated) return refuse(res, NOT_ACTIVATED);
  res.json({ ok: true });
}

async function apply(deps: ProposalRouteDeps, res: Response, context: ProposalContext, body: z.infer<typeof APPLY>): Promise<void> {
  const { workspace } = context;
  const { proposal } = await deps.proposals.read(workspace);
  if (proposal === undefined || proposal.id !== body.id) return refuse(res, STALE);
  const plan = await planApply(context, proposal, body.items);
  if ('refusal' in plan) return refuse(res, plan.refusal);
  // Read again: the checks run git, and a session's hive_propose does not wait on this chain
  if ((await deps.proposals.read(workspace)).proposal?.id !== body.id) return refuse(res, STALE);
  await save(deps, res, workspace, plan.config, body);
}

async function discard(deps: ProposalRouteDeps, res: Response, workspace: string, id: string): Promise<void> {
  if ((await deps.proposals.read(workspace)).proposal?.id !== id) return refuse(res, STALE);
  const after = await deps.proposals.discard(workspace, id);
  if (after.proposal !== undefined) return refuse(res, STALE); // another was saved in between, and the store left it alone
  res.json({ ok: true });
}

/** GET /workspaces/proposals, GET /workspaces/:name/proposal, and POST …/apply and …/discard, behind the server's host, secret and x-hive-ui gates. */
export function registerProposalRoutes(app: Express, deps: ProposalRouteDeps): void {
  app.get('/workspaces/proposals', async (_req: Request, res: Response) => {
    const live = deps.requireLive(res);
    if (!live) return;
    res.json({ workspaces: await Promise.all(live.runtime.config.comb.workspaces.map(({ name }) => readSummary(deps, name))) });
  });
  app.get('/workspaces/:name/proposal', (req: Request, res: Response) => onWorkspace(deps, req, res, 'read', async (context) => {
    const { proposal } = await deps.proposals.read(context.workspace);
    res.json(proposal === undefined ? {} : { proposal: await shown(context, proposal) });
  }));
  // The workspace is read on the chain, not at arrival: a Settings save queued first may have renamed or removed it
  app.post('/workspaces/:name/proposal/apply', async (req: Request, res: Response) => {
    const body = bodyOf(APPLY, req, res);
    if (body) await deps.queueSave(() => onWorkspace(deps, req, res, 'apply', (context) => apply(deps, res, context, body)));
  });
  app.post('/workspaces/:name/proposal/discard', async (req: Request, res: Response) => {
    const body = bodyOf(DISCARD, req, res);
    if (body) await deps.queueSave(() => onWorkspace(deps, req, res, 'discard', ({ workspace }) => discard(deps, res, workspace, body.id)));
  });
}
