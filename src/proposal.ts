// A workspace's proposal over today's config (#1405): what a save stamps and leaves out, why a Settings save would refuse an item, and the
// proposal as the page reads it. Nothing here writes: the store keeps the file, and only the user's click applies an item.
import { isDeepStrictEqual } from 'node:util';
import { ranAgent } from './agents.js';
import { parseConfig, workspaceByName } from './config.js';
import type { MachineFor } from './machine.js';
import { affectsOf, applyItem, stampItem, todayOf } from './proposal-items.js';
import { isProblem, problemText } from './reason.js';
import { forkRefusal, nestedRefusal, setupRefusal, workspacesRefusal } from './settings-save.js';
import type { Variable } from './template-variables.js';
import type { Config, ProposalItem, ProposalSession, ProposedItem, ShownItem, ShownProposal, State, Worker, WorkspaceProposal } from './types.js';
import { saveRefusal, savedValues } from './variable-save.js';
import type { IsStopped } from './wsl/stopped.js';

/** An item left out of a save: its value is today's already. index: its place in the sent list. */
export interface DroppedItem { index: number; item: ProposedItem }

/** The sent items as a proposal, today's value stamped on each; no proposal when every one is already set. */
export function stampProposal(
  config: Config, workspace: string, items: readonly ProposedItem[], by: Pick<WorkspaceProposal, 'id' | 'at' | 'session'>,
): { proposal?: WorkspaceProposal; dropped: DroppedItem[] } {
  const read = items.map((item, index) => ({ item, index, was: todayOf(config, workspace, item) }));
  const isSet = ({ item, was }: (typeof read)[number]): boolean => isDeepStrictEqual(was, item.value);
  const dropped = read.filter(isSet).map(({ index, item }) => ({ index, item }));
  const kept = read.filter((entry) => !isSet(entry)).map(({ item, was }, i) => stampItem(item, `i${i + 1}`, was));
  return kept.length === 0 ? { dropped } : { proposal: { ...by, items: kept }, dropped };
}

/** What a proposal is read against. hive: the Hive's own variable definitions. */
export interface ProposalContext {
  live: { config: Config; state: State }; workspace: string; hive: readonly Variable[]; machineFor: MachineFor; isStopped: IsStopped;
}

// Another workspace that is broken blames no item, and git runs on this one alone
const only = (config: Config, workspace: string): Config =>
  ({ ...config, comb: { ...config.comb, workspaces: config.comb.workspaces.filter((w) => w.name === workspace) } });

// A call on a stopped distro would wake it: a read that only shows something never does
async function isAsleep({ live, workspace, isStopped }: ProposalContext): Promise<boolean> {
  const machine = workspaceByName(live.config, workspace)?.machine;
  return machine !== undefined && isStopped(machine);
}

function parseRefusal(next: Config): string | undefined {
  try {
    parseConfig(next);
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// Over the live config: over `next`, saveRefusal would find every value already saved and check none
function variablesRefusal({ live, workspace, hive }: ProposalContext, next: Config): string | undefined {
  const before = workspaceByName(live.config, workspace)?.variables ?? {};
  const after = workspaceByName(next, workspace)?.variables ?? {};
  const changed = Object.keys(after).filter((name) => !Object.hasOwn(before, name) || before[name] !== after[name]);
  return changed.map((name) => saveRefusal(live.config, hive, name, savedValues(next, name))?.error).find((error) => error !== undefined);
}

/** Why a Settings save or a variable save would refuse `next`, in its own words. Only what differs from the live config reaches git; what is
 * wrong with the workspace's folder today is `shown`'s to say. */
export async function itemRefusal(context: ProposalContext, next: Config): Promise<string | undefined> {
  const { live, workspace, machineFor } = context;
  const pure = parseRefusal(next) ?? setupRefusal(only(next, workspace), machineFor)?.message ?? variablesRefusal(context, next);
  if (pure !== undefined) return pure;
  const reposOf = (config: Config): string[] | undefined => workspaceByName(config, workspace)?.nestedRepos;
  if (isDeepStrictEqual(reposOf(live.config), reposOf(next)) || (await isAsleep(context))) return undefined;
  // The live one goes along: without it the workspace reads as new, and the check may install Node on its distro
  return (await nestedRefusal(only(next, workspace), machineFor, only(live.config, workspace)))?.message;
}

/** What no item of a workspace's own kinds can repair: its folder, the nested repos it already has, its fork. */
export async function standingRefusal(context: ProposalContext): Promise<string | undefined> {
  if (await isAsleep(context)) return undefined;
  const { live, workspace, machineFor } = context;
  const config = only(live.config, workspace);
  const refusal = (await workspacesRefusal(config, machineFor, { config, state: live.state }))
    ?? (await nestedRefusal(config, machineFor, config)) ?? (await forkRefusal(config, machineFor, config));
  return refusal?.message;
}

// A target that is gone or taken has no next config to check
async function applyRefusal(context: ProposalContext, item: ProposalItem): Promise<string | undefined> {
  const next = applyItem(context.live.config, context.workspace, item);
  return isProblem(next) ? problemText(next) : itemRefusal(context, next);
}

async function showItem(context: ProposalContext, item: ProposalItem, standing: string | undefined): Promise<ShownItem> {
  const { live: { config }, workspace } = context;
  const today = todayOf(config, workspace, item);
  const read = { ...item, ...(today === undefined ? {} : { today }), affects: affectsOf(config, workspace, item) };
  if (item.applied) return { ...read, isOutOfDate: false };
  const refusal = standing ?? (await applyRefusal(context, item));
  return { ...read, ...(refusal === undefined ? {} : { refusal }), isOutOfDate: !isDeepStrictEqual(today, item.was) };
}

/** The proposal as the page reads it, computed at every read. */
export async function shown(context: ProposalContext, proposal: WorkspaceProposal): Promise<ShownProposal> {
  const standing = await standingRefusal(context);
  const items = await Promise.all(proposal.items.map((item) => showItem(context, item, standing)));
  return { id: proposal.id, at: proposal.at, session: proposal.session, items };
}

/** The session a run is, as a proposal keeps it (#1407). A run that is live has its runId and its activity; its sessionId may come later (Codex). */
export const sessionOf = (worker: Worker): ProposalSession => ({
  runId: worker.runId ?? '', activityId: worker.activityId ?? '', agent: ranAgent(worker), ...(worker.sessionId === undefined ? {} : { sessionId: worker.sessionId }),
});
