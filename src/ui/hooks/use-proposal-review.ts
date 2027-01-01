import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppliedSettings } from '@/hooks/use-applied-settings';
import { readProposal, useProposalSummaries } from '@/lib/proposals';
import { NEW_REVIEW, replacedAt, type Review, type ReviewProblem, tickedOf, withFailedRead, withNext, withRead, withToggle } from '@/lib/proposal-review';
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
  /** Answers whether the page is still on the visit it was on at the call. */
  const stay = (): (() => boolean) => {
    const own = visit.current;
    return () => own !== undefined && visit.current === own;
  };
  return { review: held.workspace === workspace ? held.review : NEW_REVIEW, change, read, drop, stay };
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
  return {
    isShown: isPending, shown: review.shown, hasFailedToRead: review.hasFailedToRead, replacedAt: replacedAt(review, summary),
    isBusy: applied.isApplying || review.isRereading, ticked: tickedOf(review), problem: review.problem,
    toggle: (id) => change((last) => withToggle(last, id)),
    showNext: () => {
      change(withNext);
      if (review.next === undefined) void read(); // known by the summary only
    },
    retry: () => {
      change((last) => ({ ...last, hasFailedToRead: false }));
      void read();
    },
  };
}
