// The workspaces' proposals as the page knows them (#1410): the summaries, read again on each event of the state stream, and the offers to ask
// the agent still open. Module state, as new-workspace.ts: the card's row, the proposal page and the toast sit in different trees.
import { useSyncExternalStore } from 'react';
import type { TerminalSize } from '../../terminal-wire.js';
import type { OpenResult, ProposalKind, ProposalSummary } from '../../types.js';
import { currentLanguage, LOCALE, type MessageKey, t } from '../i18n.js';
import { getJson, postJson, WriteCancelled } from './api.js';
import { agoText } from './memory-view.js';
import type { WorkspaceDraft } from './settings-form.js';
import { readView, writeView } from './view-state.js';

let summaries: readonly ProposalSummary[] | undefined; // undefined until the first read lands
let sent = 0;
let landed = 0;
const views = new Set<() => void>();
const listeners = new Set<(workspace: string) => void>();

const subscribe = (view: () => void): (() => void) => {
  views.add(view);
  return () => { views.delete(view); };
};
const draw = (): void => { for (const view of views) view(); };

/** The state stream's `proposal` event: this workspace's file changed. */
export const emitProposalEvent = (workspace: string): void => { for (const listener of listeners) listener(workspace); };
export function onProposalEvent(listener: (workspace: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Reads every workspace's summary. A read overtaken by a newer one is dropped; a failure keeps what is known and rejects. */
export async function refreshProposals(): Promise<void> {
  sent += 1;
  const read = sent;
  const { workspaces } = await getJson<{ workspaces?: ProposalSummary[] }>('/workspaces/proposals');
  if (!Array.isArray(workspaces)) throw new TypeError('the answer lists no workspace');
  if (read < landed) return;
  landed = read;
  summaries = workspaces;
  draw();
}

export const summariesNow = (): readonly ProposalSummary[] | undefined => summaries;
export const useProposalSummaries = (): readonly ProposalSummary[] | undefined => useSyncExternalStore(subscribe, summariesNow);
export const useProposalSummary = (workspace: string): ProposalSummary | undefined => useProposalSummaries()?.find((s) => s.workspace === workspace);

/** Opens the session that reads the repository. postJson and not act: a refusal shows on the row, never as a toast. */
export const askProposal = (workspace: string, size: TerminalSize | undefined): Promise<OpenResult> =>
  postJson<OpenResult>(`/workspaces/${encodeURIComponent(workspace)}/proposal/ask`, { size });

const REFUSED: Readonly<Record<string, MessageKey>> = { mcp_off: 'proposal.refused.mcp_off', unknown_workspace: 'proposal.refused.unknown_workspace' };
const MACHINE_NEEDS = 'machine_needs'; // src/machine-refusals.ts's code, whose message is already in the Hive's language

/** The row's line for an ask that failed; undefined for a write the user cancelled (#469). */
export function askProblem(err: unknown): string | undefined {
  if (err instanceof WriteCancelled) return undefined;
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  if (code === MACHINE_NEEDS && typeof message === 'string') return message;
  return t((typeof code === 'string' ? REFUSED[code] : undefined) ?? 'proposal.refused.unexpected');
}

export type OfferRow = Pick<WorkspaceDraft, 'name' | 'savedName'>;

/** The workspaces whose offer is open. Those and not the ones already offered: a workspace from before the offer existed stays quiet. */
export function openOffers(): readonly string[] {
  const stored = readView('proposalOffers');
  return Array.isArray(stored) && stored.every((name) => typeof name === 'string') ? stored : [];
}
export const useIsOffered = (workspace: string): boolean => useSyncExternalStore(subscribe, () => openOffers().includes(workspace));

function writeOffers(next: readonly string[]): void {
  if (JSON.stringify(next) === JSON.stringify(openOffers())) return; // every save comes here, and most change nothing
  writeView('proposalOffers', next);
  draw();
}
export const closeOffer = (workspace: string): void => writeOffers(openOffers().filter((name) => name !== workspace));

/** The offers open once `rows` are saved: a new row's, and an open one whose workspace keeps its name. A renamed one goes, as its proposal does. */
export const offersAfterSave = (open: readonly string[], rows: readonly OfferRow[]): string[] =>
  rows.flatMap(({ name, savedName }) => (savedName === '' || (open.includes(savedName) && name.trim() === savedName) ? [name.trim()] : []));
export const offerAfterSave = (rows: readonly OfferRow[]): void => writeOffers(offersAfterSave(openOffers(), rows));

const WORDS = ['setup', 'variables', 'commands', 'repository', 'editor'] as const; // the order they are read in
const WORD_OF: Record<ProposalKind, (typeof WORDS)[number]> = {
  setup: 'setup', teardown: 'setup', setupTimeout: 'setup', teardownTimeout: 'setup', variable: 'variables', command: 'commands', semaphore: 'commands',
  baseBranch: 'repository', nestedRepo: 'repository', formatter: 'editor', checker: 'editor', languageServer: 'editor',
};

/** `preparo, variáveis e comandos`: what the kinds are about, each word once. */
export function kindsText(kinds: readonly ProposalKind[]): string {
  const words = WORDS.filter((word) => kinds.some((kind) => WORD_OF[kind] === word));
  return new Intl.ListFormat(LOCALE[currentLanguage()], { type: 'conjunction' }).format(words.map((word) => t(`proposal.kind.${word}`)));
}

/** How long ago `at` was; never under a minute. */
export const sinceText = (at: string): string => agoText(Date.now() - Date.parse(at));

/** Tests only. */
export function resetProposals(): void {
  summaries = undefined;
  sent = 0;
  landed = 0;
  listeners.clear();
}
