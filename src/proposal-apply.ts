// What applying a proposal's ticked items would write (#1408): the items folded over the live config, or the one refusal that stops them all.
// Nothing here writes; the route (server-proposal.ts) does, on the settings chain.
import { parseConfig, workspaceByName } from './config.js';
import { waitRefusal } from './machines.js';
import { applyItem } from './proposal-items.js';
import { itemRefusal, type ProposalContext, standingRefusal } from './proposal.js';
import { isProblem, problemText } from './reason.js';
import type { Refusal } from './server-tasks.js';
import type { Config, ProposalItem, WorkspaceProposal } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;

/** The config an apply writes, or why it writes none. The refusal's item: the one at fault; absent when it is the workspace. */
export type ApplyPlan = { config: Config } | { refusal: Refusal };

const notPending = (id: string): ApplyPlan => ({ refusal: { status: HTTP_CONFLICT, code: 'item_not_pending', message: `item ${id} is not pending`, item: id } });
const workspaceRefused = (message: string): ApplyPlan => ({ refusal: { status: HTTP_BAD_REQUEST, code: 'workspace_refused', message } });
const itemRefused = ({ id }: ProposalItem, message: string): ApplyPlan => ({ refusal: { status: HTTP_BAD_REQUEST, code: 'item_refused', message, item: id } });

// The save's checks leave an unchanged workspace on an unreachable machine unchecked, so a new path there is asked for first. It wakes the distro
async function reachRefusal({ live, workspace, machineFor }: ProposalContext): Promise<string | undefined> {
  const target = workspaceByName(live.config, workspace);
  return target === undefined ? undefined : (await waitRefusal(machineFor(target), target.path))?.message;
}

// The first item whose addition is refused is named, so a set that fails together names one too.
// ponytail: each step after a nested repo checks every one added so far in git again; at most 50 items, so check only the new one if it is ever slow
async function fold(context: ProposalContext, ticked: readonly ProposalItem[]): Promise<ApplyPlan> {
  let config = context.live.config;
  for (const item of ticked) {
    const next = applyItem(config, context.workspace, item);
    if (isProblem(next)) return itemRefused(item, problemText(next));
    const refusal = await itemRefusal(context, next);
    if (refusal !== undefined) return itemRefused(item, refusal);
    config = next;
  }
  return { config: parseConfig(config) }; // what a Settings save writes too
}

/** The ticked items, in the proposal's order, over the live config. Only a ticked nested repo may wake a stopped distro: its path is checked there. */
export async function planApply(context: ProposalContext, proposal: WorkspaceProposal, itemIds: readonly string[]): Promise<ApplyPlan> {
  const stranger = itemIds.find((id) => !proposal.items.some((item) => item.id === id && !item.applied));
  if (stranger !== undefined) return notPending(stranger);
  const ticked = proposal.items.filter((item) => itemIds.includes(item.id));
  const isReached = ticked.some((item) => item.kind === 'nestedRepo');
  const unreached = isReached ? await reachRefusal(context) : undefined;
  if (unreached !== undefined) return workspaceRefused(unreached);
  const checked: ProposalContext = isReached ? { ...context, isStopped: async () => false } : context;
  const standing = await standingRefusal(checked);
  return standing === undefined ? fold(checked, ticked) : workspaceRefused(standing);
}
