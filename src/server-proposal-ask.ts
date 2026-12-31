// "Ask the agent" on a workspace (#1407): opens a local session on /hive:setup and keeps it as the workspace's `asked`, until a proposal is
// saved. The page words a refusal by its code.
import type { Express, Request, Response } from 'express';
import { localActivityId } from './activities.js';
import { workspaceByName } from './config.js';
import type { Logger } from './log.js';
import { needRefusal } from './machine-refusals.js';
import { errorName } from './memory.js';
import type { ProposalStore } from './proposal-store.js';
import { sessionOf } from './proposal.js';
import { answerOpen, type Refusal, refuse, type TaskRouteDeps } from './server-tasks.js';
import { spawnedRun } from './tasks.js';
import { sizeIn } from './terminal-wire.js';
import type { Config, Effect, OptionalTool } from './types.js';

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const SETUP_PROMPT = '/hive:setup'; // the one line every agent gets, as a skill stage's (agentPrompt)
// A session that cannot read the settings or save the proposal would only spend a run
const NEEDED: readonly OptionalTool[] = ['hive_settings', 'hive_propose'];

export interface ProposalAskDeps extends Pick<TaskRouteDeps, 'dispatch' | 'started' | 'language' | 'machineFor' | 'latest'> {
  requireLive(res: Response): { runtime: { config: Pick<Config, 'comb' | 'mcp'> } } | undefined;
  proposals: Pick<ProposalStore, 'ask'>;
  log: Pick<Logger, 'error'>;
}

// Why the session may not open; undefined: it may
function askRefusal(deps: ProposalAskDeps, config: Pick<Config, 'comb' | 'mcp'>, name: string): Refusal | undefined {
  const workspace = workspaceByName(config, name);
  if (workspace === undefined) return { status: HTTP_NOT_FOUND, code: 'unknown_workspace', message: 'unknown workspace' };
  if (config.mcp.off.some((tool) => NEEDED.includes(tool))) return { status: HTTP_CONFLICT, code: 'mcp_off', message: 'turn on hive_settings and hive_propose in Plugins › MCP' };
  return needRefusal(deps.machineFor(workspace), name, deps.language());
}

// After the session opened, so one that does not open leaves the earlier ask alone.
// ponytail: a proposal saved before this write would leave a stale `asked`. An agent would have to start, read and save within milliseconds of
// its pty; if one ever does, name the run in the event and write `asked` before the dispatch
async function keepAsked(deps: ProposalAskDeps, workspace: string, effects: Effect[]): Promise<void> {
  const run = spawnedRun(effects);
  const isOpen = run !== undefined && (await deps.started(run.ptyId).then(() => true, () => false));
  const worker = isOpen ? deps.latest()?.workers.find((w) => w.runId === run.ptyId && w.status !== 'empty') : undefined;
  if (worker === undefined) return;
  try {
    // startedAt: an ended local session's entry carries the same one, which is how the page finds a session whose id came later
    await deps.proposals.ask(workspace, { at: worker.startedAt ?? new Date().toISOString(), session: sessionOf(worker) });
  } catch (err) {
    deps.log.error(`proposal ${workspace}: the asked session was not stored (${errorName(err)})`); // it runs: a failure here would invite a second one
  }
}

export function registerProposalAskRoute(app: Express, deps: ProposalAskDeps): void {
  app.post('/workspaces/:name/proposal/ask', async (req: Request, res: Response) => {
    const live = deps.requireLive(res);
    if (!live) return;
    const name = String(req.params.name);
    const refusal = askRefusal(deps, live.runtime.config, name);
    if (refusal !== undefined) return refuse(res, refusal);
    const effects = await deps.dispatch({ type: 'newLocalSession', activityId: localActivityId(name), prompt: SETUP_PROMPT }, sizeIn(req.body));
    await keepAsked(deps, name, effects);
    await answerOpen(deps, effects, res);
  });
}
