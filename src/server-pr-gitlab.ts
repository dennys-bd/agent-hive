// The PR page's writes on a GitLab MR (#1059, #1060, #1061): a general note, the title and description, a thread's reply and its resolve, a
// line comment, the review and the checks' re-run (#790), each under the host's account after the open guard, and the merge with its own guard.
// server-pr-github.ts's routes branch here on the host; a GitHub PR never reaches this file.
import type { Response } from 'express';
import type { GitlabApi } from './gitlab/api.js';
import { GitlabUnreachable } from './gitlab/changes.js';
import { readMrCi, retryPipeline } from './gitlab/pipelines.js';
import { type MergeGuard, mergeGuard, mergeMr, MrHeadMoved, projectMethods } from './gitlab/pr-merge.js';
import { type MrRefusalReason, type MrReviewAsk, MrReviewRefused, postLineComment, sendMrReview } from './gitlab/pr-review.js';
import { discussionThread, editMr, type MrGuard, mrGuard, postNote, replyToThread, resolveThread, UnknownThread } from './gitlab/pr-writes.js';
import { heldChecks, type MergeAsk, type MergeOutcome, type MergeRead } from './merge-step.js';
import { isMergeable, type MergeBlocker, mergeBlocker } from './pr-github.js';
import { mergeStateOfMr } from './read-model/gitlab-normalize.js';
import type { PrLink } from './repo-host.js';
import type { IssueEdit } from './repos/github-repos.js';
import {
  answerMerge, CHANGED_MESSAGE, clearSentDrafts, githubRefusal, MERGE_NO_PERMISSION, type MergeHostDeps, METHOD_MESSAGE, NOT_OPEN_MESSAGE, OWN_MESSAGE,
  type PrRouteDeps, type PrTarget, RERUN_NO_PERMISSION, STALE_MESSAGE, UNKNOWN_THREAD_MESSAGE,
} from './server-pr.js';
import { refuse } from './server-review.js';
import type { Refusal } from './server-tasks.js';
import type { CiPrRead, LineAnchor, MergeMethod, PrDraft, PrState } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_BAD_GATEWAY = 502;
const DOWNGRADED_MESSAGE = 'o GitLab publicou a revisão mas não marcou mudanças pedidas (registrou reviewed)';
const OPENED = 'opened'; // `locked` is a merge in flight: no longer written to
const MERGED = 'merged';
const CLOSED = 'closed';
const BLOCKED_MESSAGE = 'PR não pode ser mergeado';
// The page's pr.blocker words in Portuguese (#592), the language of the routes' messages
const BLOCKER_WORDS: Record<MergeBlocker, string> = {
  draft: 'rascunho', conflicts: 'em conflito', blocked: 'bloqueado pelas regras do repositório', behind: 'atrás da base', unknown: 'ainda calculando',
  merged: 'já mergeado', closed: 'fechado',
};
// A review's or a line comment's refusals before any write (#1060)
const REVIEW_REFUSALS: Record<MrRefusalReason, Refusal> = {
  stale: { status: HTTP_CONFLICT, message: 'o PR mudou desde a leitura da página, atualize' },
  own: { status: HTTP_BAD_REQUEST, message: OWN_MESSAGE },
  pending: { status: HTTP_CONFLICT, message: 'há rascunhos pendentes da sua conta neste MR no GitLab; publique ou apague-os lá' },
};

/** One write on the guarded MR: true once GitLab took it, false once its own refusal is out. */
type Write = (api: GitlabApi, guard: MrGuard) => Promise<boolean>;

// The page reads updatedAt from GraphQL, the guard from REST: one instant may come in another precision. Either unparsable is a change
function sameInstant(a: string, b: string): boolean {
  const at = Date.parse(a);
  return Number.isFinite(at) && at === Date.parse(b);
}

// The host's account: none, or a store that could not be read, reaches no GitLab (#1058)
async function accountOf(deps: Pick<PrRouteDeps, 'gitlab'>, host: string): Promise<GitlabApi> {
  const api = await deps.gitlab(host).catch(() => undefined);
  if (api === undefined) throw new GitlabUnreachable();
  return api;
}

// The account, the open guard, then the write. A failure is the answer githubFailure maps it to, logged under GitLab; an unknown thread the
// 404, a review's refusal its own answer (#1060). False once a refusal is out
async function written(deps: PrRouteDeps, res: Response, found: PrTarget, write: Write): Promise<boolean> {
  const { host, repository } = found.ref;
  try {
    const api = await accountOf(deps, host);
    const guard = await mrGuard(api, repository, found.number);
    if (guard.state === OPENED) return await write(api, guard);
    refuse(res, { status: HTTP_CONFLICT, message: NOT_OPEN_MESSAGE });
  } catch (err) {
    if (err instanceof UnknownThread) refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_THREAD_MESSAGE });
    else if (err instanceof MrReviewRefused) refuse(res, REVIEW_REFUSALS[err.reason]);
    else githubRefusal(deps, res, err, `pr #${found.number}`, 'write', host);
  }
  return false;
}

// Every write broadcasts prReview (#592), as GitHub's. A note, an edit or a review first refetches the MR's page past the cooldown, so the next
// GET shows it; refetchGitlab never rejects (the loop logs a failure), so a write GitLab took is never answered as a refusal, unless `refusal`
// says what GitLab did not do (#1060). runs: how many pipelines a re-run retried (#790). No read model: the event alone
async function done(deps: PrRouteDeps, res: Response, found: PrTarget, { refetch, refusal, runs }: { refetch: boolean; refusal?: Refusal; runs?: number }): Promise<void> {
  if (refetch) await deps.readModel?.refetchGitlab(found.ref.host, found.ref.repository, found.number, { again: true });
  deps.notifyPrReview(found.url);
  if (refusal === undefined) res.json({ ok: true, ...(runs === undefined ? {} : { runs }) });
  else refuse(res, refusal);
}

/** POST …/comments on a GitLab MR (#1059): a general note. */
export async function gitlabComment(deps: PrRouteDeps, res: Response, found: PrTarget, body: string): Promise<void> {
  const sent = await written(deps, res, found, async (api) => {
    await postNote(api, found.ref.repository, found.number, body);
    return true;
  });
  if (sent) await done(deps, res, found, { refetch: true });
}

/** POST PR_ROUTE on a GitLab MR (#1059): the title and description, refused when GitLab's updated_at is not the instant the page read. */
export async function gitlabEdit(deps: PrRouteDeps, res: Response, found: PrTarget, asked: { edit: IssueEdit; updatedAt: string }): Promise<void> {
  const sent = await written(deps, res, found, async (api, guard) => {
    if (!sameInstant(guard.updatedAt, asked.updatedAt)) {
      refuse(res, { status: HTTP_CONFLICT, message: CHANGED_MESSAGE });
      return false;
    }
    await editMr(api, found.ref.repository, found.number, asked.edit);
    return true;
  });
  if (sent) await done(deps, res, found, { refetch: true });
}

/** POST …/threads/:thread/reply on a GitLab MR (#1059): a note in the thread's discussion. The page reads …/changes?fresh=1 for it. */
export async function gitlabReply(deps: PrRouteDeps, res: Response, found: PrTarget, thread: string, text: string): Promise<void> {
  const { repository } = found.ref;
  const sent = await written(deps, res, found, async (api) => {
    await replyToThread(api, repository, found.number, await discussionThread(api, repository, found.number, thread), text);
    return true;
  });
  if (sent) await done(deps, res, found, { refetch: false });
}

/** POST …/threads/:thread/resolve on a GitLab MR (#1059): resolve or reopen. The page reads …/changes?fresh=1 for it. */
export async function gitlabResolve(deps: PrRouteDeps, res: Response, found: PrTarget, thread: string, resolved: boolean): Promise<void> {
  const { repository } = found.ref;
  const sent = await written(deps, res, found, async (api) => {
    await resolveThread(api, repository, found.number, await discussionThread(api, repository, found.number, thread), resolved);
    return true;
  });
  if (sent) await done(deps, res, found, { refetch: false });
}

/** POST …/checks/rerun on a GitLab MR (#790): each pipeline holding a failed check of the MR's head, its own or a child's, retried once. */
export async function gitlabRerun(deps: PrRouteDeps, res: Response, found: PrTarget): Promise<void> {
  const { host, repository } = found.ref;
  let runs = 0;
  const sent = await written(deps, res, found, async (api) => {
    const read = await readMrCi(api, { url: found.url, link: { host, repository, number: found.number } });
    if (read.canPush === false) {
      refuse(res, { status: HTTP_FORBIDDEN, message: RERUN_NO_PERMISSION });
      return false;
    }
    const projects = new Map(read.checks.flatMap(({ state, runId, gitlab }): [number, string][] => // a pipeline's id is the host's own: no two projects share one
      (state === 'failure' && runId !== undefined && gitlab !== undefined ? [[runId, gitlab.project]] : [])));
    for (const [pipeline, project] of projects) await retryPipeline(api, project, pipeline);
    runs = projects.size;
    return true;
  });
  if (sent) await done(deps, res, found, { refetch: true, runs });
}

// What the guard alone refuses, before the project is read: an MR not open, a head the page did not show, no right to merge (#854's 403)
function guardRefusal(guard: MergeGuard, head: string): Refusal | undefined {
  if (guard.state !== OPENED) return { status: HTTP_CONFLICT, message: NOT_OPEN_MESSAGE };
  if (guard.sha !== head) return { status: HTTP_CONFLICT, message: STALE_MESSAGE };
  if (!guard.canMerge) return { status: HTTP_FORBIDDEN, message: MERGE_NO_PERMISSION };
  return undefined;
}

// What the merge itself would be refused for: a method the project does not allow now, or GitLab's own verdict as #592's blocker. REST's
// detailed_merge_status is GraphQL's in lower case, so #1055's one mapping reads both; a fast-forward MR behind its base reads need_rebase,
// behind, and is refused: the Hive never rebases a head the page did not show
function mergeRefusal(guard: MergeGuard, method: MergeMethod, methods: readonly MergeMethod[]): Refusal | undefined {
  if (!methods.includes(method)) return { status: HTTP_BAD_REQUEST, message: METHOD_MESSAGE };
  const blocker = mergeBlocker({ state: 'open', isDraft: guard.draft, mergeState: mergeStateOfMr(guard.detailedMergeStatus.toUpperCase()) });
  return blocker === undefined ? undefined : { status: HTTP_CONFLICT, message: `${BLOCKED_MESSAGE}: ${BLOCKER_WORDS[blocker]}` };
}

/** A merge on GitLab (#1061, #1240): the account, the guard, the project's methods, then the merge with sha: head, so a push after the guard is
 * GitLab's 409, answered as the stale head. 'already' for an MR GitLab has merged (#849). publish: the MR page's refetch past the cooldown. */
export async function mergeOnGitlab(deps: MergeHostDeps, { host, repository, number }: PrLink, url: string, ask: MergeAsk): Promise<MergeOutcome> {
  try {
    const api = await accountOf(deps, host);
    const guard = await mergeGuard(api, repository, number);
    if (guard.state === MERGED) return { kind: 'already' };
    const refusal = guardRefusal(guard, ask.head) ?? mergeRefusal(guard, ask.method, await projectMethods(api, repository));
    if (refusal !== undefined) return { kind: 'refused', refusal };
    await mergeMr(api, repository, number, { head: ask.head, squash: ask.method === 'squash' });
  } catch (err) {
    return err instanceof MrHeadMoved ? { kind: 'refused', refusal: { status: HTTP_CONFLICT, message: STALE_MESSAGE } } : { kind: 'failed', err, what: 'write' };
  }
  deps.log.info(`pr #${number} merged from the Hive (${ask.method})`);
  const publish = async (): Promise<void> => {
    await deps.readModel?.refetchGitlab(host, repository, number, { again: true });
    deps.notifyPrReview(url);
  };
  return { kind: 'merged', publish };
}

// GitLab names its one reason, and only these two are its checks'. A pipeline it says is running is never read as done, whatever the jobs say
function checksHolding(status: string, ci: CiPrRead): MergeRead['checks'] {
  if (status === 'ci_still_running') return heldChecks(ci) ?? 'pending';
  return status === 'ci_must_pass' ? heldChecks(ci) ?? 'failed' : undefined;
}

/** A GitLab MR as an approval's merge decides on it (#1240): the guard and the project's methods, then, on one GitLab would not merge now, its jobs as
 * the CI wait reads them. A `locked` one is a merge in flight: still open, its state unknown. */
export async function readGitlabMerge(deps: Pick<PrRouteDeps, 'gitlab'>, link: PrLink, url: string): Promise<MergeRead> {
  const api = await accountOf(deps, link.host);
  const { state, sha, draft, detailedMergeStatus: status, canMerge, ...branches } = await mergeGuard(api, link.repository, link.number);
  const known: PrState = state === MERGED || state === CLOSED ? state : 'open';
  const guard = { state: known, head: sha, canPush: canMerge, methods: await projectMethods(api, link.repository), ...branches };
  if (state !== OPENED) return { ...guard, mergeState: 'unknown' };
  const own = draft ? 'draft' : mergeStateOfMr(status.toUpperCase());
  if (isMergeable(own)) return { ...guard, mergeState: own };
  const ci = await readMrCi(api, { url, link });
  const checks = checksHolding(status, ci);
  return { ...guard, mergeState: ci.conflicting === true ? 'conflicts' : own, ...(ci.base === undefined ? {} : { base: ci.base }), ...(checks === undefined ? {} : { checks }) };
}

/** What the approval's list shows of an MR now (#1240): its commit and the methods its project allows. */
export async function gitlabShown(deps: Pick<PrRouteDeps, 'gitlab'>, { host, repository, number }: PrLink): Promise<Pick<MergeRead, 'head' | 'methods'>> {
  const api = await accountOf(deps, host);
  const [{ sha }, methods] = await Promise.all([mergeGuard(api, repository, number), projectMethods(api, repository)]);
  return { head: sha, methods };
}

/** POST …/merge on a GitLab MR (#1061). */
export async function gitlabMerge(deps: PrRouteDeps, res: Response, found: PrTarget, ask: MergeAsk): Promise<void> {
  const link = { host: found.ref.host, repository: found.ref.repository, number: found.number };
  await answerMerge(deps, res, found, await mergeOnGitlab(deps, link, found.url, ask));
}

/** POST …/comment on a GitLab MR (#1060): one line comment as a diff discussion at the head the page showed. As a reply, no refetch: the page
 * reads …/changes?fresh=1 for the new thread. */
export async function gitlabLineComment(deps: PrRouteDeps, res: Response, found: PrTarget, head: string, anchor: LineAnchor, text: string): Promise<void> {
  const sent = await written(deps, res, found, async (api, guard) => {
    await postLineComment(api, found.ref.repository, found.number, guard, head, anchor, text);
    return true;
  });
  if (sent) await done(deps, res, found, { refetch: false });
}

/** POST …/review on a GitLab MR (#1060): the stored drafts as draft notes published together, with the summary and the event. Once GitLab
 * published them they are cleared and the page refetched (approvals, decision); a change request GitLab recorded as reviewed then answers 502. */
export async function gitlabReview(deps: PrRouteDeps, res: Response, found: PrTarget, ask: MrReviewAsk, drafts: PrDraft[]): Promise<void> {
  const subject = `pr #${found.number}`;
  const warn = (line: string): void => deps.log.warn(`${subject}: ${line}`);
  let downgraded = false;
  const sent = await written(deps, res, found, async (api, guard) => {
    ({ downgraded } = await sendMrReview(api, found.ref.repository, found.number, guard, ask, drafts, warn));
    return true;
  });
  if (!sent) return;
  await clearSentDrafts(deps, found.url, drafts);
  if (downgraded) warn(DOWNGRADED_MESSAGE);
  await done(deps, res, found, { refetch: true, ...(downgraded ? { refusal: { status: HTTP_BAD_GATEWAY, message: DOWNGRADED_MESSAGE } } : {}) });
}
