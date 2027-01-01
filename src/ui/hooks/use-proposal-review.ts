import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppliedSettings } from '@/hooks/use-applied-settings';
import { tPlural } from '@/i18n';
import { WriteCancelled } from '@/lib/api';
import { applyProposal, discardProposal, readProposal, refreshProposals, useProposalSummaries } from '@/lib/proposals';
import {
  answerOf, APPLIED, codeOf, isLastApply, NEW_REVIEW, problemText, replacedAt, type Review, type ReviewProblem, tickedOf, withAnswer, withFailedRead, withNext, withRead, withToggle,
} from '@/lib/proposal-review';
import { toast } from '@/lib/toast';
import type { ShownProposal } from '../../types';

export interface ProposalReview {
  isShown: boolean; // the workspace has a pending proposal, so its page is what Settings shows
  shown?: ShownProposal; // what the page draws; undefined before the first read
  hasFailedToRead: boolean;
  replacedAt?: string; // when the proposal that took its place was saved
  isBusy: boolean; // an apply, until the proposal is read again
  ticked: ReadonlySet<string>; // ids
  problem?: ReviewProblem;
  toggle(id: string): void; showNext(): void; retry(): void;
  apply(): void; // the ticked items
  discard(): Promise<void>; // rejects when it failed, for the dialog to stay
}

// What the page holds for one visit of a workspace: leaving the page drops it, and every read on its way
function useHeld(workspace: string | undefined) {
  const [held, setHeld] = useState<{ workspace?: string; review: Review }>({ workspace, review: NEW_REVIEW });
  const visit = useRef<object | undefined>(undefined);
  const reads = useRef(0);
  const change = useCallback((update: (review: Review) => Review): void => {
    setHeld((last) => ({ workspace, review: update(last.workspace === workspace ? last.review : NEW_REVIEW) }));
  }, [workspace]);
  const drop = useCallback((): void => { reads.current += 1; }, []);
  const read = useCallback(async (): Promise<void> => {
    if (workspace === undefined) return;
    drop();
    const own = reads.current; // only the latest read lands
    try {
      const shown = await readProposal(workspace);
      if (own === reads.current) change((review) => withRead(review, shown));
    } catch (err) {
      console.error('proposals: one was not read', err);
      if (own === reads.current) change(withFailedRead);
    }
  }, [workspace, change, drop]);
  useEffect(() => {
    setHeld({ workspace, review: NEW_REVIEW });
    visit.current = workspace === undefined ? undefined : {};
    return () => {
      visit.current = undefined;
      drop();
    };
  }, [workspace, drop]);
  const renew = (): void => { visit.current = {}; }; // another proposal: an answer about the last one is not about it
  /** Answers whether the page is still on the visit, and the proposal, it was on at the call. */
  const stay = (): (() => boolean) => {
    const own = visit.current;
    return () => own !== undefined && visit.current === own;
  };
  return { review: held.workspace === workspace ? held.review : NEW_REVIEW, change, read, drop, renew, stay };
}

type Held = ReturnType<typeof useHeld>;

// The summaries, and through them the proposal. When they cannot be read, the page still needs the proposal to stop waiting
function reread({ read }: Held, isHere: () => boolean): void {
  refreshProposals().catch((err: unknown) => {
    console.error('proposals: not read', err);
    if (isHere()) void read();
  });
}

async function sendApply(workspace: string, shown: ShownProposal, ids: readonly string[], held: Held, applied: AppliedSettings): Promise<void> {
  const isHere = held.stay();
  held.change((last) => ({ ...last, problem: undefined }));
  const answer = await applyProposal(workspace, shown.id, ids).then(() => APPLIED, (err: unknown) => {
    if (!(err instanceof WriteCancelled)) console.error('proposals: not applied', err);
    return answerOf(err);
  });
  const isApplied = answer === APPLIED;
  applied.settle(answer.isUnchanged);
  if (answer.toast !== undefined) toast.error(answer.toast);
  // Whether or not the page still shows: the event of the write may have closed it before this answer
  if (isApplied && isLastApply(shown, ids)) toast.success(tPlural('proposal.closed', shown.items.length, { workspace, n: shown.items.length }));
  if (isHere()) {
    if (answer.isStale) held.drop(); // a read from before the answer
    held.change((last) => withAnswer(last, answer, isApplied ? ids : []));
  } else if (answer.problem !== undefined) toast.error(problemText(answer.problem, shown));
  if (answer.isStale) reread(held, isHere);
}

async function sendDiscard(workspace: string, shown: ShownProposal, held: Held): Promise<void> {
  const isHere = held.stay();
  // stale: there is nothing left of it to discard, and the read shows what took its place
  await discardProposal(workspace, shown.id).catch((err: unknown) => { if (codeOf(err) !== 'stale_proposal') throw err; });
  reread(held, isHere);
}

/** The review of the pending proposal of `workspace` (#1411), held by Settings: the page and the bar in the footer's place both draw it. */
export function useProposalReview(workspace: string | undefined, applied: AppliedSettings, onClosed: (workspace: string) => void): ProposalReview {
  const summaries = useProposalSummaries();
  const held = useHeld(workspace);
  const { review, change, read } = held;
  const summary = workspace === undefined ? undefined : summaries?.find((each) => each.workspace === workspace)?.proposal;
  const isPending = summary !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list of summaries is an event, or the stream back: the proposal may have changed
  useEffect(() => { if (isPending) void read(); }, [summaries, isPending, read]);
  // #1410: a proposal that closed takes its page out of the view, or the workspace's next one would replace the list under the user
  const closed = summaries !== undefined && !isPending ? workspace : undefined;
  const close = useRef(onClosed);
  close.current = onClosed;
  useEffect(() => { if (closed !== undefined) close.current(closed); }, [closed]);
  const { shown } = review;
  const ticked = tickedOf(review);
  const replaced = replacedAt(review, summary);
  return {
    isShown: isPending, shown, hasFailedToRead: review.hasFailedToRead, replacedAt: replaced,
    isBusy: applied.isApplying || review.isRereading, ticked, problem: review.problem,
    toggle: (id) => change((last) => withToggle(last, id)),
    showNext: () => {
      held.renew();
      change(withNext);
      if (review.next === undefined) void read(); // known by the summary only
    },
    retry: () => {
      change((last) => ({ ...last, hasFailedToRead: false }));
      void read();
    },
    apply: () => {
      if (workspace === undefined || shown === undefined || ticked.size === 0 || replaced !== undefined || review.isRereading || !applied.begin()) return;
      void sendApply(workspace, shown, [...ticked], held, applied);
    },
    discard: async () => { if (workspace !== undefined && shown !== undefined) await sendDiscard(workspace, shown, held); },
  };
}
