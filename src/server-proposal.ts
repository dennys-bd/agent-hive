// A proposal's routes (#1408): every workspace's in one summary, and one workspace's as the page shows it. The store sends the state stream's
// event, once per change; nothing here does.
import type { Express, Request, Response } from 'express';
import { workspaceByName } from './config.js';
import type { Logger } from './log.js';
import { errorName } from './memory.js';
import type { ProposalStore } from './proposal-store.js';
import { type ProposalContext, shown } from './proposal.js';
import { type Refusal, refuse } from './server-tasks.js';
import type { Config, ProposalFile, ProposalSummary, State } from './types.js';

const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const UNKNOWN: Refusal = { status: HTTP_NOT_FOUND, code: 'unknown_workspace', message: 'unknown workspace' };
const FAILED: Refusal = { status: HTTP_SERVER_ERROR, code: 'proposal_failed', message: 'the proposal could not be read or changed; see hive.log' };

export interface ProposalRouteDeps extends Pick<ProposalContext, 'hive' | 'machineFor' | 'isStopped'> {
  requireLive(res: Response): { state: State; runtime: { config: Config } } | undefined;
  proposals: Pick<ProposalStore, 'read'>;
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
  const left = items.filter((item) => !item.applied).length;
  return { ...quiet, proposal: { id, at, session, left, applied: items.length - left } };
}

// One file that cannot be read must not blank every row
const readSummary = (deps: ProposalRouteDeps, workspace: string): Promise<ProposalSummary> =>
  deps.proposals.read(workspace).then((file) => summaryOf(workspace, file), (err: unknown) => {
    logged(deps, workspace, 'summary not read', err);
    return { workspace };
  });

/** GET /workspaces/proposals and GET /workspaces/:name/proposal, behind the server's host and secret gates. */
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
}
