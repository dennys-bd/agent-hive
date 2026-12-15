// The fixture of a wait stage checking reviews (#1184), over stage-wait.ts's flow, shared by the stage-reviews and server-reviews tests.
import { recordsOf, withRecord } from '../../src/activities.js';
import { reduce, type Reduced } from '../../src/orchestrator.js';
import type { PrReviewsRead, Stage, State, TaskPr, Transition } from '../../src/types.js';
import { ID, live, PASSED, polled } from './stage-wait.js';

export const APP = 'https://github.com/acme/app/pull/7';
export const SITE = 'https://github.com/acme/site/pull/3';
export const CHANGES: Transition = { from: 'PR', to: 'Build', when: 'changesRequested', prompt: 'Read the review and fix it' };
export const ONLY_REVIEWS: Partial<Stage> = { conditions: ['reviews'] };
export const WITH_APPROVAL: Partial<Stage> = { conditions: ['approval', 'reviews'] };
/** The task's live record holding these PRs, each open unless it says otherwise. */
export function withPrs(s: State, ...prs: (string | TaskPr)[]): State {
  const record = recordsOf(s, ID).at(-1);
  if (record === undefined) throw new Error('the wait gave the task no record');
  return withRecord(s, { ...record, prs: prs.map((pr) => (typeof pr === 'string' ? { url: pr, state: 'open' as const } : pr)) });
}
export const waiting = (wait: Partial<Stage> = WITH_APPROVAL, transitions: Transition[] = [PASSED, CHANGES], ...prs: (string | TaskPr)[]): State =>
  withPrs(polled(transitions, wait).state, ...(prs.length === 0 ? [APP] : prs));
export const approved = (url = APP): PrReviewsRead => ({ url, decision: 'approved', changes: [], approvals: 1 });
export const pending = (url = APP): PrReviewsRead => ({ url, decision: 'pending', changes: [], approvals: 0 });
export const asking = (ids: string[] = ['R1'], url = APP): PrReviewsRead => ({ url, decision: 'changes', changes: ids, approvals: 0 });
export const readReviews = (s: State, ...prs: PrReviewsRead[]): Reduced => reduce(s, { type: 'reviewsRead', activityId: live(s)?.id ?? 'none', prs });
export const firedOn = (s: State, url = APP): string[] | undefined => recordsOf(s, ID).flatMap((r) => r.prs ?? []).find((pr) => pr.url === url)?.changesFired;
