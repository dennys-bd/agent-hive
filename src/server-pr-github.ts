import type { Express, Request, Response } from 'express';
import { activityOf } from './activities.js';
import { ciQuery, parseCi } from './ci-checks.js';
import { isNodeId, isOid, prBodyOf, prTextOf } from './pr-bodies.js';
import {
  COMMENT_MUTATION, EDIT_MUTATION, isMergeMethod, isReviewEvent, MERGE_MUTATION, mergeVariables, parseGuard, parseThreads, PR_GUARD_QUERY, PR_THREADS_QUERY,
  PrNotFound, type PrGuard, REPLY_MUTATION, RESOLVE_MUTATION, REVIEW_MUTATION, reviewVariables, UNRESOLVE_MUTATION,
} from './pr-github.js';
import { heldChecks, type MergeAsk, type MergeOutcome, type MergeRead } from './merge-step.js';
import { mergesPr, MERGING_MESSAGE } from './on-approve.js';
import { isObject, mergeState } from './pr-checks.js';
import { commentFromGql, pullFromGql, reviewFromGql } from './read-model/normalize.js';
import type { WriteAnswer } from './read-model/write-answer.js';
import { aliasOf, prNumber, prRepo } from './pull-requests.js';
import { parseLineAnchor } from './review-bodies.js';
import type { GithubClient } from './github-on.js';
import {
  answerMerge, boundTo, CHANGED_MESSAGE, clearSentDrafts, githubRefusal, MERGE_NO_PERMISSION, type MergeHostDeps, METHOD_MESSAGE, NOT_OPEN_MESSAGE, OWN_MESSAGE, PR_ROUTE,
  type PrRouteDeps, type PrTarget, prTarget, readPrFile, RERUN_NO_PERMISSION, STALE_MESSAGE, UNKNOWN_THREAD_MESSAGE,
} from './server-pr.js';
import { gitlabComment, gitlabEdit, gitlabLineComment, gitlabMerge, gitlabReply, gitlabRerun, gitlabResolve, gitlabReview } from './server-pr-gitlab.js';
import { GITHUB_HOST } from './repo-host.js';
import { badRequest, refuse } from './server-review.js';
import { type AnswerOf, BODY_MAX, editOf, storeWriteAnswer, TITLE_MAX } from './server-repos.js';
import type { Refusal } from './server-tasks.js';
import { PR_BODY_MAX, type PrReviewEventInput, REVIEW_TEXT_MAX } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_FORBIDDEN = 403;
const COMMENT_MESSAGE = `head (o sha que a página mostrou), anchor e text (1 a ${REVIEW_TEXT_MAX} caracteres) são obrigatórios`;
const TEXT_MESSAGE = `text precisa ter de 1 a ${REVIEW_TEXT_MAX} caracteres`;
const RESOLVE_MESSAGE = 'resolved precisa ser true ou false';
const MERGE_MESSAGE = 'method (merge, squash ou rebase) e head são obrigatórios';
const NOTHING_MESSAGE = 'nothing to send: a comment review needs a summary or a draft';
const REVIEW_MESSAGE = `head (o sha que a página mostrou), event (comment, approve ou request_changes) e body (até ${PR_BODY_MAX} caracteres) são obrigatórios`;
const EDIT_MESSAGE = `title (1 a ${TITLE_MAX} caracteres) ou body (até ${BODY_MAX}) e o updatedAt que a página leu são obrigatórios`;
const PR_COMMENT_MESSAGE = `body must be 1 to ${PR_BODY_MAX} characters`;
const SUBMITTING_MESSAGE = 'a revisão já está sendo enviada';

const bodyOf = (req: Request): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;
type Bound = PrRouteDeps & GithubClient; // a route's deps once its PR is named (#1329)

// The PR as GitHub answers it on this request, open, and at `head` when one is given: never comment on code the page did not show. A lean read
// (#187): the guards' fields only. Undefined once the refusal is out
async function openPr(deps: Bound, res: Response, url: string, head?: string): Promise<PrGuard | undefined> {
  let view: PrGuard;
  try {
    view = parseGuard(await deps.gql(PR_GUARD_QUERY, { url }));
  } catch (err) {
    githubRefusal(deps, res, err, `pr #${prNumber(url)}`);
    return undefined;
  }
  const refusal = closedOrMoved(view, head);
  if (refusal === undefined) return view;
  refuse(res, refusal);
  return undefined;
}

function closedOrMoved(view: PrGuard, head: string | undefined): Refusal | undefined {
  if (view.state !== 'open') return { status: HTTP_CONFLICT, message: NOT_OPEN_MESSAGE };
  return head !== undefined && head !== view.head ? { status: HTTP_CONFLICT, message: STALE_MESSAGE } : undefined;
}

// A mutation through gh: its data, or undefined once GitHub's refusal is out as the 502 with its message as it came (a missing scope, a merge
// queue, a moved head), logged too (#849)
async function mutate(deps: Bound, res: Response, url: string, query: string, variables: Record<string, unknown>): Promise<{ data: unknown } | undefined> {
  try {
    return { data: await deps.gqlJson(query, variables) };
  } catch (err) {
    githubRefusal(deps, res, err, `pr #${prNumber(url)}`, 'write');
    return undefined;
  }
}

// Every write broadcasts prReview (#592): an open page on the link reads again
function done(deps: PrRouteDeps, res: Response, url: string): void {
  deps.notifyPrReview(url);
  res.json({ ok: true });
}

const at = (data: unknown, ...path: string[]): unknown => path.reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), data);

// A PR write's answer as rows (#187): the PR's issues row and flags, and what `more` adds under the PR's node id
const prAnswer = (url: string, pr: unknown, more: (source: string, pullNodeId: string) => WriteAnswer = () => ({})): AnswerOf => (source) => {
  const { issue, flags } = pullFromGql(source, prRepo(url), pr);
  return { issues: [issue], pullFlags: [flags], ...more(source, issue.nodeId) };
};
const reviewAnswer = (url: string, data: unknown): AnswerOf => {
  const review = at(data, 'addPullRequestReview', 'pullRequestReview');
  return prAnswer(url, at(review, 'pullRequest'), (source, pullNodeId) => {
    const row = reviewFromGql(source, prRepo(url), pullNodeId, review);
    return row === undefined ? {} : { reviews: [row] };
  });
};
const commentAnswer = (url: string, data: unknown): AnswerOf =>
  prAnswer(url, at(data, 'addComment', 'subject'), (source, pullNodeId) => ({ comments: [commentFromGql(source, prRepo(url), pullNodeId, at(data, 'addComment', 'commentEdge', 'node'))] }));

// GitHub took the write: its answer goes into the read model before the answer, so the next GET shows it (#187); then prReview and ok
async function doneWith(deps: PrRouteDeps, res: Response, url: string, answerOf: AnswerOf): Promise<void> {
  await storeWriteAnswer(deps, prRepo(url), answerOf);
  done(deps, res, url);
}

// enviar (#592): a review with that comment alone, published at once. A GitLab MR's is a diff discussion (#1060)
function registerCommentRoute(app: Express, deps: PrRouteDeps): void {
  app.post(`${PR_ROUTE}/comment`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    if (!found) return;
    const { head } = bodyOf(req);
    const anchor = parseLineAnchor(bodyOf(req).anchor);
    const text = prTextOf(bodyOf(req).text);
    if (!isOid(head) || !anchor || text === undefined) return badRequest(res, COMMENT_MESSAGE);
    if (found.ref.host !== GITHUB_HOST) return gitlabLineComment(deps, res, found, head, anchor, text);
    const on = boundTo(deps, found.url, found.ref);
    const view = await openPr(on, res, found.url, head);
    const sent = view && (await mutate(on, res, found.url, REVIEW_MUTATION, reviewVariables(view.id, head, 'comment', '', [{ anchor, text }])));
    if (sent) await doneWith(deps, res, found.url, reviewAnswer(found.url, sent.data));
  });
}

/** What the review popover sends (#758). */
interface ReviewAsk { head: string; event: PrReviewEventInput; body: string }

// The stored drafts as the threads of one review, with its event and summary; GitHub takes all of it or none, so they are cleared only once it
// did. An approval or a change request on the viewer's own PR is refused here: GitHub would refuse it after the read anyway. A GitLab MR's go
// to GitLab (#1060)
async function submitReview(deps: PrRouteDeps, res: Response, found: PrTarget, ask: ReviewAsk): Promise<void> {
  const { url } = found;
  const file = await readPrFile(deps, res, url);
  if (!file) return;
  if (ask.event === 'comment' && file.drafts.length === 0 && ask.body === '') return refuse(res, { status: HTTP_CONFLICT, message: NOTHING_MESSAGE });
  if (found.ref.host !== GITHUB_HOST) return gitlabReview(deps, res, found, ask, file.drafts);
  const on = boundTo(deps, url, found.ref);
  const view = await openPr(on, res, url, ask.head);
  if (!view) return;
  if (ask.event !== 'comment' && view.author === view.viewer) return badRequest(res, OWN_MESSAGE);
  const sent = await mutate(on, res, url, REVIEW_MUTATION, reviewVariables(view.id, ask.head, ask.event, ask.body, file.drafts));
  if (!sent) return;
  await storeWriteAnswer(deps, prRepo(url), reviewAnswer(url, sent.data));
  await clearSentDrafts(deps, url, file.drafts);
  deps.notifyPrReview(url);
  res.json({ ok: true });
}

// send review (#592, #758): the popover's event and summary with every draft; on a GitLab MR too (#1060)
function registerReviewRoute(app: Express, deps: PrRouteDeps): void {
  // One review per PR at a time (#592): GitHub takes a second as a second review. Per server, so two never share it
  const submitting = new Set<string>();
  app.post(`${PR_ROUTE}/review`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    if (!found) return;
    const { head, event } = bodyOf(req);
    const body = prBodyOf(bodyOf(req).body ?? '');
    if (!isOid(head) || !isReviewEvent(event) || body === undefined) return badRequest(res, REVIEW_MESSAGE);
    if (submitting.has(found.url)) return refuse(res, { status: HTTP_CONFLICT, message: SUBMITTING_MESSAGE });
    submitting.add(found.url);
    try {
      await submitReview(deps, res, found, { head, event, body });
    } finally {
      submitting.delete(found.url);
    }
  });
}

// The conversation a route names, one of the PR's as GitHub answers it now; undefined once the refusal is out
async function threadOn(deps: Bound, req: Request, res: Response, url: string): Promise<string | undefined> {
  if (!(await openPr(deps, res, url))) return undefined;
  let ids: string[];
  try {
    ids = parseThreads(await deps.gql(PR_THREADS_QUERY, { url })).threads.map((thread) => thread.id);
  } catch (err) {
    githubRefusal(deps, res, err, `pr #${prNumber(url)}`);
    return undefined;
  }
  const id = req.params.thread;
  if (isNodeId(id) && ids.includes(id)) return id;
  refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_THREAD_MESSAGE });
  return undefined;
}

// A reply and resolver / reabrir (#592): straight to GitHub, one call each; a reply belongs to a public conversation, never a draft. A GitLab
// MR's go to GitLab (#1059)
function registerThreadRoutes(app: Express, deps: PrRouteDeps): void {
  app.post(`${PR_ROUTE}/threads/:thread/reply`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    if (!found) return;
    const text = prTextOf(bodyOf(req).text);
    if (text === undefined) return badRequest(res, TEXT_MESSAGE);
    if (found.ref.host !== GITHUB_HOST) return gitlabReply(deps, res, found, String(req.params.thread), text);
    const on = boundTo(deps, found.url, found.ref);
    const thread = await threadOn(on, req, res, found.url);
    if (thread !== undefined && (await mutate(on, res, found.url, REPLY_MUTATION, { thread, body: text }))) done(deps, res, found.url);
  });
  app.post(`${PR_ROUTE}/threads/:thread/resolve`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    if (!found) return;
    const { resolved } = bodyOf(req);
    if (typeof resolved !== 'boolean') return badRequest(res, RESOLVE_MESSAGE);
    if (found.ref.host !== GITHUB_HOST) return gitlabResolve(deps, res, found, String(req.params.thread), resolved);
    const on = boundTo(deps, found.url, found.ref);
    const thread = await threadOn(on, req, res, found.url);
    if (thread !== undefined && (await mutate(on, res, found.url, resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION, { thread }))) done(deps, res, found.url);
  });
}

// What the guard alone refuses a merge for: never code the page did not show, nor what GitHub would refuse after the read (#854)
function mergeRefusal(view: PrGuard, { method, head }: MergeAsk): Refusal | undefined {
  const refusal = closedOrMoved(view, head);
  if (refusal !== undefined) return refusal;
  if (!view.canPush) return { status: HTTP_FORBIDDEN, message: MERGE_NO_PERMISSION };
  return view.methods.includes(method) ? undefined : { status: HTTP_BAD_REQUEST, message: METHOD_MESSAGE };
}

/** A merge on GitHub (#592, #1240): the guard read now, then the merge at the head asked. A PR GitHub already merged is 'already' (#849). */
export async function mergeOnGithub(deps: Omit<MergeHostDeps, 'github' | 'gitlab'> & GithubClient, url: string, ask: MergeAsk): Promise<MergeOutcome> {
  let what: 'read' | 'write' = 'read';
  try {
    const view = parseGuard(await deps.gql(PR_GUARD_QUERY, { url }));
    if (view.state === 'merged') return { kind: 'already' };
    const refusal = mergeRefusal(view, ask);
    if (refusal !== undefined) return { kind: 'refused', refusal };
    what = 'write';
    const data = await deps.gqlJson(MERGE_MUTATION, mergeVariables(view.id, ask.head, ask.method));
    deps.log.info(`pr #${prNumber(url)} merged from the Hive (${ask.method})`);
    const publish = async (): Promise<void> => {
      await storeWriteAnswer(deps, prRepo(url), prAnswer(url, at(data, 'mergePullRequest', 'pullRequest')));
      deps.notifyPrReview(url);
    };
    return { kind: 'merged', publish };
  } catch (err) {
    return { kind: 'failed', err, what };
  }
}

/** A GitHub PR as an approval's merge decides on it (#1240): the guard, then its merge state and checks in one answer. A check it cannot read throws,
 * so the approval asks again rather than decide without it. */
export async function readGithubMerge({ gql }: Pick<GithubClient, 'gql'>, url: string): Promise<MergeRead> {
  const { state, head, canPush, methods, branch } = parseGuard(await gql(PR_GUARD_QUERY, { url }));
  const guard = { state, head, canPush, methods, ...(branch === undefined ? {} : { branch }) };
  if (state !== 'open') return { ...guard, mergeState: 'unknown' };
  const data = await gql(ciQuery([url]) ?? '');
  const [ci] = parseCi([url], data);
  if (ci === undefined) throw new Error('not a readable checks answer');
  const status = ci.conflicting === true ? 'conflicts' : mergeState(aliasOf(data, 0)?.mergeStateStatus);
  const checks = status === 'blocked' ? heldChecks(ci) : undefined;
  return { ...guard, mergeState: status, ...(ci.base === undefined ? {} : { base: ci.base }), ...(checks === undefined ? {} : { checks }) };
}

/** What the approval's list shows of a GitHub PR now (#1240): its commit and the methods its repository allows. */
export async function githubShown({ gql }: Pick<GithubClient, 'gql'>, url: string): Promise<Pick<MergeRead, 'head' | 'methods'>> {
  const { head, methods } = parseGuard(await gql(PR_GUARD_QUERY, { url }));
  return { head, methods };
}

// mergear (#592): a method the repository allows, at the head the page showed; #592's rule on a task's PR. A PR without a task only merges (#758).
// A GitLab MR merges on GitLab (#1061)
function registerMergeRoute(app: Express, deps: PrRouteDeps): void {
  app.post(`${PR_ROUTE}/merge`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    if (!found) return;
    const { method, head } = bodyOf(req);
    if (!isMergeMethod(method) || !isOid(head)) return badRequest(res, MERGE_MESSAGE);
    if (found.task !== undefined && mergesPr(activityOf(found.state, found.task.item.itemId), found.url)) return refuse(res, { status: HTTP_CONFLICT, message: MERGING_MESSAGE }); // #1240
    if (found.ref.host !== GITHUB_HOST) return gitlabMerge(deps, res, found, { method, head });
    await answerMerge(deps, res, found, await mergeOnGithub(boundTo(deps, found.url, found.ref), found.url, { method, head }));
  });
}

// The page's title and description, and a general comment (#758): straight to GitHub on an open PR. An edit checks the updatedAt the page read,
// so a newer PR on GitHub is a 409, as the issue page's (#757). ponytail: read then write, as #757's. A GitLab MR's go to GitLab (#1059)
function registerPageWrites(app: Express, deps: PrRouteDeps): void {
  app.post(PR_ROUTE, async (req: Request, res: Response) => {
    const asked = editOf(req.body);
    if (asked === undefined) return badRequest(res, EDIT_MESSAGE);
    const found = await prTarget(deps, req, res, { gitlab: true });
    if (!found) return;
    if (found.ref.host !== GITHUB_HOST) return gitlabEdit(deps, res, found, asked);
    const on = boundTo(deps, found.url, found.ref);
    const view = await openPr(on, res, found.url);
    if (!view) return;
    if (view.updatedAt !== asked.updatedAt) return refuse(res, { status: HTTP_CONFLICT, message: CHANGED_MESSAGE });
    const sent = await mutate(on, res, found.url, EDIT_MUTATION, { pr: view.id, ...asked.edit });
    if (sent) await doneWith(deps, res, found.url, prAnswer(found.url, at(sent.data, 'updatePullRequest', 'pullRequest')));
  });
  app.post(`${PR_ROUTE}/comments`, async (req: Request, res: Response) => {
    const body = prBodyOf(bodyOf(req).body);
    if (body === undefined || body === '') return badRequest(res, PR_COMMENT_MESSAGE);
    const found = await prTarget(deps, req, res, { gitlab: true });
    if (!found) return;
    if (found.ref.host !== GITHUB_HOST) return gitlabComment(deps, res, found, body);
    const on = boundTo(deps, found.url, found.ref);
    const view = await openPr(on, res, found.url);
    const sent = view && (await mutate(on, res, found.url, COMMENT_MUTATION, { pr: view.id, body }));
    if (sent) await doneWith(deps, res, found.url, commentAnswer(found.url, sent.data));
  });
}

// re-executar falhas (#854): the head's failed Actions runs, each once, through gh with an argv; refused without push rights on the PR's repository
function registerRerunRoute(app: Express, deps: PrRouteDeps): void {
  app.post(`${PR_ROUTE}/checks/rerun`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    if (!found) return;
    if (found.ref.host !== GITHUB_HOST) return gitlabRerun(deps, res, found);
    const on = boundTo(deps, found.url, found.ref);
    if (await openPr(on, res, found.url) === undefined) return;
    const subject = `pr #${prNumber(found.url)}`;
    let read: ReturnType<typeof parseCi>[number] | undefined;
    try {
      [read] = parseCi([found.url], await on.gql(ciQuery([found.url]) ?? ''));
    } catch (err) {
      return githubRefusal(deps, res, err, subject);
    }
    if (read === undefined) return githubRefusal(deps, res, new PrNotFound(), subject);
    if (read.canPush === false) return refuse(res, { status: HTTP_FORBIDDEN, message: RERUN_NO_PERMISSION });
    const runs = [...new Set(read.checks.flatMap((c) => (c.state === 'failure' && c.runId !== undefined ? [c.runId] : [])))];
    for (const runId of runs) {
      try {
        await on.gh(['run', 'rerun', String(runId), '--failed', '-R', prRepo(found.url)]);
      } catch (err) {
        return githubRefusal(deps, res, err, subject, 'write');
      }
    }
    deps.notifyPrReview(found.url);
    res.json({ ok: true, runs: runs.length });
  });
}

/** The PR page's writes to GitHub (#592, #758): each reads the PR first through the lean guard, answers 409 unless it is open (a merge also takes a merged PR, #849), 502 with GitHub's message on a refusal, logged (#849), and upserts its answer into the read model (#187). */
export function registerPrGithubRoutes(app: Express, deps: PrRouteDeps): void {
  registerCommentRoute(app, deps);
  registerReviewRoute(app, deps);
  registerThreadRoutes(app, deps);
  registerMergeRoute(app, deps);
  registerRerunRoute(app, deps);
  registerPageWrites(app, deps);
}
