import { recordsOf } from './activities.js';
import { isDelivered, openPrUrls, prRepo } from './pull-requests.js';
import { none, type Reduced } from './reducer-kit.js';
import { conditionsOf, settle, waitOf } from './stage-wait.js';
import { stageOf, taskId } from './tasks.js';
import type { Activity, ActivityRecord, HiveEvent, PrReviewDecision, PrReviewsRead, Stage, State } from './types.js';

// The reviews condition of a wait stage (#1184), beside stage-ci.ts. Pure: every function returns new objects. The wait's reader (server-ci.ts)
// answers reviewsRead at every tick, a pass included, so an approval dismissed later takes the pass back; every outcome goes through settle.

type ReviewsReadEvent = Extract<HiveEvent, { type: 'reviewsRead' }>;
// asking: the PRs whose standing review asks for changes, what a firing marks; undefined: a read failed and the others are approved, so nothing can be said
type Verdict = { kind: 'passed' | 'pending' } | { kind: 'changes'; asking: PrReviewsRead[] } | undefined;

/** Whether the activity waits in a stage that checks reviews (#1184): what the reader reads them for. */
export const checksReviews = (state: Pick<State, 'stages'>, { wait }: Activity): boolean =>
  wait !== undefined && conditionsOf(stageOf(state.stages, wait.stage)).includes('reviews');

// GitHub's decision wins; a repository that requires no review gives none, and its latest reviews decide
const standingOf = ({ decision, changes, approvals }: PrReviewsRead): PrReviewDecision =>
  decision ?? (changes.length > 0 ? 'changes' : approvals > 0 ? 'approved' : 'pending');

// A link may sit on two of the task's records, after an activity was deleted: what fired on either counts
const firedOn = (records: readonly ActivityRecord[], url: string): string[] =>
  records.flatMap((r) => r.prs ?? []).filter((pr) => pr.url === url).flatMap((pr) => pr.changesFired ?? []);

/** The links the reviews condition counts (#1184): all but those of a repository in `reviewsExcept`, whatever its case. */
export function countedUrls({ reviewsExcept = [] }: Pick<Stage, 'reviewsExcept'>, urls: readonly string[]): string[] {
  const except = reviewsExcept.map((repo) => repo.toLowerCase());
  return urls.filter((url) => !except.includes(prRepo(url).toLowerCase()));
}

// The task's open PRs as its records hold them now, not as the read asked: one opened since is missing from `prs` and holds the verdict
function judge(records: ActivityRecord[], stage: Stage, prs: readonly PrReviewsRead[]): Verdict {
  const open = openPrUrls(records);
  if (open.length === 0) return { kind: isDelivered(records) ? 'passed' : 'pending' };
  const counted = countedUrls(stage, open);
  const reads = counted.flatMap((url) => prs.filter((pr) => pr.url === url).slice(0, 1));
  const asking = reads.filter((pr) => standingOf(pr) === 'changes');
  // each review fires once: GitHub keeps the request standing after the fix is pushed, until the reviewer reviews again
  if (asking.some((pr) => pr.changes.some((id) => !firedOn(records, pr.url).includes(id)))) return { kind: 'changes', asking };
  // before the PRs left out: what was read already says no, and a pass must not outlive it
  if (reads.some((pr) => standingOf(pr) !== 'approved')) return { kind: 'pending' };
  return reads.length < counted.length ? undefined : { kind: 'passed' };
}

// The wait's verdict on one read; undefined for an activity that waits for no review, and for a task its source is closing
function verdictOf(state: State, { activityId, prs }: ReviewsReadEvent): Verdict {
  const wait = waitOf(state, activityId);
  const stage = wait && stageOf(state.stages, wait.activity.wait.stage);
  if (!wait || !stage || wait.task.leaving || !checksReviews(state, wait.activity)) return undefined;
  return judge(recordsOf(state, taskId(wait.task)), stage, prs);
}

// The requests that fire, on every record of the task holding their PR: replaced, not added to, so the list never outgrows the reviews standing
function withFired(state: State, activityId: string, asking: readonly PrReviewsRead[]): State {
  const ids = new Map(asking.map((pr) => [pr.url, pr.changes]));
  const task = waitOf(state, activityId)?.task;
  if (task === undefined) return state;
  const marked = (r: ActivityRecord): ActivityRecord => ({ ...r, prs: r.prs?.map((pr) => (ids.has(pr.url) ? { ...pr, changesFired: ids.get(pr.url) } : pr)) });
  return { ...state, activityRecords: state.activityRecords.map((r) => (r.taskIds.includes(taskId(task)) && r.prs !== undefined ? marked(r) : r)) };
}

/** One read of a wait's reviews (#1184), reported through settle: a request for changes not fired yet fires changesRequested at once, every
 * counted PR approved passes, anything else is pending. The same state when the read failed for a PR or changed nothing. */
export function reviewsRead(state: State, event: ReviewsReadEvent): Reduced {
  const verdict = verdictOf(state, event);
  if (verdict === undefined) return none(state);
  if (verdict.kind !== 'changes') return settle(state, event.activityId, 'reviews', verdict.kind);
  return settle(withFired(state, event.activityId, verdict.asking), event.activityId, 'reviews', { trigger: 'changesRequested' });
}

/** Whether this read passes the condition (#1184): the reader dispatches it after the CI's then and before it otherwise, so passed never fires on
 * a result the same read contradicts. */
export const reviewsReadPassed = (state: State, event: ReviewsReadEvent): boolean => verdictOf(state, event)?.kind === 'passed';
