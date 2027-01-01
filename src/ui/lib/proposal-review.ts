// The state of a proposal's review page (#1411): what it shows, what the user ticked, and what an apply's answer does to both. Pure; the hook
// over it is use-proposal-review.ts.
import type { ShownItem, ShownProposal } from '../../types.js';
import { type MessageKey, t } from '../i18n.js';
import { WriteCancelled } from './api.js';
import { hidesText, itemTitle } from './proposal-item.js';
import { visibleText } from './visible-text.js';

export type ReviewProblem =
  | { kind: 'refused'; item: string; reason: string } // item: its id
  | { kind: 'message'; text: string };
interface Touch { isTicked: boolean; today: string | undefined } // today: the value the user saw, as text
export interface Review {
  shown?: ShownProposal; // what the page draws; undefined before the first read
  next?: ShownProposal; // another proposal, saved since
  hasFailedToRead: boolean;
  isRereading: boolean; // from an answer until the proposal is read again
  touches: Readonly<Record<string, Touch>>; // by item id
  problem?: ReviewProblem;
}
export const NEW_REVIEW: Review = { hasFailedToRead: false, isRereading: false, touches: {} };

const todayText = ({ today }: ShownItem): string | undefined => JSON.stringify(today);
const isTickable = ({ applied, refusal }: ShownItem): boolean => !applied && refusal === undefined;

// A touch holds only for the value of today it was made over: an item that goes out of date under the user needs a new look
function isTicked(item: ShownItem, touches: Review['touches']): boolean {
  if (!isTickable(item)) return false;
  const touch: Touch | undefined = touches[item.id];
  return touch !== undefined && touch.today === todayText(item) ? touch.isTicked : !item.isOutOfDate && item.affects.length === 0 && !hidesText(item);
}
export const tickedOf = ({ shown, touches }: Review): ReadonlySet<string> =>
  new Set((shown?.items ?? []).filter((item) => isTicked(item, touches)).map((item) => item.id));

/** When the proposal that took this one's place was saved; undefined while none did. summary: what the list of all last said, which may be
 *  behind the read, so only a newer one counts. */
export function replacedAt({ shown, next }: Review, summary?: { id: string; at: string }): string | undefined {
  if (shown === undefined) return undefined;
  if (next !== undefined) return next.at;
  return summary !== undefined && summary.id !== shown.id && summary.at > shown.at ? summary.at : undefined;
}

// Unticking the refused item answers the error; so does a read that says by itself the item is invalid or applied
const withoutAnswered = (review: Review): Review =>
  (review.problem?.kind === 'refused' && !tickedOf(review).has(review.problem.item) ? { ...review, problem: undefined } : review);

/** read: undefined when the workspace has none, which the summaries tell too: they close the page. */
export function withRead(review: Review, read?: ShownProposal): Review {
  const settled = { ...review, hasFailedToRead: false, isRereading: false };
  if (read === undefined) return settled;
  if (review.shown !== undefined && review.shown.id !== read.id) return { ...settled, next: read };
  return withoutAnswered({ ...settled, shown: read, next: undefined });
}
export const withFailedRead = (review: Review): Review => ({ ...review, hasFailedToRead: review.shown === undefined, isRereading: false });
export const withNext = ({ next }: Review): Review => ({ ...NEW_REVIEW, shown: next });

export function withToggle(review: Review, id: string): Review {
  const item = review.shown?.items.find((each) => each.id === id);
  if (item === undefined || !isTickable(item)) return review;
  const touch = { isTicked: !isTicked(item, review.touches), today: todayText(item) };
  return withoutAnswered({ ...review, touches: { ...review.touches, [id]: touch } });
}

/** What an apply's answer means. isUnchanged: nothing was written; isStale: the proposal is read again. */
export interface Answer { isUnchanged: boolean; isStale: boolean; problem?: ReviewProblem; toast?: string }
export const APPLIED: Answer = { isUnchanged: false, isStale: true };

/** applied: the ids that went through, which read as applied before the next read says so. */
export const withAnswer = (review: Review, { isStale, problem }: Answer, applied: readonly string[]): Review => ({
  ...review, problem, isRereading: isStale,
  shown: review.shown && { ...review.shown, items: review.shown.items.map((item) => (applied.includes(item.id) ? { ...item, applied: true } : item)) },
});
/** Whether applying these closes the proposal: the store drops it with its last item. */
export const isLastApply = ({ items }: ShownProposal, ids: readonly string[]): boolean => items.every((item) => item.applied || ids.includes(item.id));

const said = (isUnchanged: boolean, isStale: boolean, key: MessageKey, vars?: Record<string, string>): Answer =>
  ({ isUnchanged, isStale, problem: { kind: 'message', text: t(key, vars) } });

export function codeOf(err: unknown): string | undefined {
  const { code } = (err ?? {}) as { code?: unknown };
  return typeof code === 'string' ? code : undefined;
}
function refusedItem(err: unknown): string | undefined {
  const { body } = (err ?? {}) as { body?: { item?: unknown } };
  return typeof body?.item === 'string' ? body.item : undefined;
}

/** A failed apply in words. An answer that never came does not say that nothing was applied: it may have been. */
export function answerOf(err: unknown): Answer {
  if (err instanceof WriteCancelled) return { isUnchanged: true, isStale: false };
  const reason = err instanceof Error ? visibleText(err.message) : '';
  const item = refusedItem(err);
  switch (codeOf(err)) {
    case 'item_refused': return item === undefined ? said(false, true, 'proposal.bar.unconfirmed') : { isUnchanged: true, isStale: false, problem: { kind: 'refused', item, reason } };
    case 'workspace_refused': return said(true, true, 'proposal.bar.workspaceRefused', { reason });
    case 'item_not_pending': return said(true, true, 'proposal.bar.notPending');
    case 'stale_proposal': return { isUnchanged: true, isStale: true };
    case 'not_written': return said(true, false, 'proposal.bar.notWritten');
    case 'not_activated': return { ...APPLIED, toast: t('proposal.notActivated') };
    case 'unknown_workspace': return said(true, false, 'proposal.refused.unknown_workspace');
    default: return said(false, true, 'proposal.bar.unconfirmed');
  }
}

export function itemName(shown: ShownProposal | undefined, id: string): string {
  const item = shown?.items.find((each) => each.id === id);
  return item === undefined ? '' : itemTitle(item).name;
}
/** The problem as one text, for a toast once the page is gone. */
export const problemText = (problem: ReviewProblem, shown: ShownProposal): string =>
  (problem.kind === 'message' ? problem.text : t('proposal.bar.refused', { item: itemName(shown, problem.item) }));
