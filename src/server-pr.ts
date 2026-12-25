import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { activityOf, prsOf, taskOfPr } from './activities.js';
import { taskWorkspace } from './config.js';
import { DiffTooLarge } from './diff.js';
import { workspaceBase } from './fork.js';
import { GitlabUnreachable } from './gitlab/changes.js';
import type { GitlabAccess } from './gitlab/merge-requests.js';
import type { ApprovalMerger } from './approval-merge.js';
import { approvalMerges } from './on-approve.js';
import type { MergeOutcome } from './merge-step.js';
import { prTextOf } from './pr-bodies.js';
import { PrNotFound } from './pr-github.js';
import { conflictedFiles } from './pr-conflicts.js';
import { addPrDraft, clearSubmitted, markPrReviewed, type PrReviewStore, removePrDraft, updatePrDraft } from './pr-review-store.js';
import { prNumber } from './pull-requests.js';
import type { RefetchOutcome } from './read-model/loop.js';
import { sourceLogin } from './read-model/rows.js';
import { prDataOf, type StoredPr } from './read-model/views.js';
import { listRepositories, type RepoRef } from './repos/repositories.js';
import { buildPrLink, GITHUB_HOST } from './repo-host.js';
import { isHash, isPath, parseLineAnchor } from './review-bodies.js';
import { GITLAB_NOT_READ_MESSAGE, readingOf, type Reading, type RepoReadModel } from './server-repos.js';
import { awaitsCreation } from './server-approval.js';
import { type ChangesReader, changesReaderOf, dropStale, GitHubUnreachable, HeadMoved } from './server-pr-changes.js';
import { badRequest, errorMessage, refuse } from './server-review.js';
import { refuse as refuseWithCode } from './server-tasks.js';
import type { LiveView, Refusal, TaskRouteDeps } from './server-tasks.js';
import type { GithubClient, GithubFor } from './github-on.js';
import { MachineError } from './machine.js';
import { isUnavailable } from './machines.js';
import type { Logger } from './log.js';
import { type PrChecksRead, type PrData, type PrDraft, type PrReviewFile, REVIEW_TEXT_MAX, type State, type Task } from './types.js';

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_LARGE = 413;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
// the raw text, as #757's issue number: 1e2, 0x10 and 07 all parse to a number yet name no PR the URL spells
const PR_NUMBER = /^[1-9]\d{0,9}$/;
const NUMBER_MESSAGE = 'number must be a PR number';
const UNKNOWN_REPOSITORY_MESSAGE = 'repository is not one the Hive lists';
const UNREACHABLE_MESSAGE = 'could not reach GitHub'; // the issue page's words (#181)
const GITLAB_UNREACHABLE_MESSAGE = 'could not reach GitLab';
/** The PR write routes' words (#592, #758), GitHub's and GitLab's alike (#1059). */
export const NOT_OPEN_MESSAGE = 'PR não está aberto';
export const CHANGED_MESSAGE = 'o PR mudou no GitHub desde a leitura da página, atualize';
export const UNKNOWN_THREAD_MESSAGE = 'conversa desconhecida';
/** The merge route's words (#592, #854), GitHub's and GitLab's alike (#1061). */
export const STALE_MESSAGE = 'o PR mudou desde a última leitura, atualize';
export const MERGE_NO_PERMISSION = 'sem permissão de escrita neste repositório';
/** The checks re-run's refusal (#854), GitHub's and GitLab's alike (#790). */
export const RERUN_NO_PERMISSION = 'sem permissão para re-executar neste repositório';
export const METHOD_MESSAGE = 'método de merge não permitido neste repositório';
/** An approval or a change request on one's own PR (#758): GitHub refuses it, GitLab may allow it by setting; the Hive refuses it on both (#1060). */
export const OWN_MESSAGE = 'não dá para aprovar o próprio PR, nem pedir mudanças nele';
const HEAD_MOVED_MESSAGE = 'o PR mudou durante a leitura, atualize';
const TOO_LARGE_MESSAGE = 'diff grande demais para o visualizador'; // #270's words
const MARK_MESSAGE = 'path um texto não vazio, hash um sha256 e reviewed true ou false';
const DRAFT_MESSAGE = `anchor e text (1 a ${REVIEW_TEXT_MAX} caracteres) são obrigatórios`;
const TEXT_MESSAGE = `text precisa ter de 1 a ${REVIEW_TEXT_MAX} caracteres`;
const UNKNOWN_DRAFT_MESSAGE = 'rascunho desconhecido';

/** Every PR route's path (#758): the PR under a repository GET /repositories lists, by its host, its path in one encoded segment (#1045) and
 * its number. */
export const PR_ROUTE = '/repositories/:host/:repository/pulls/:number';

/** What the PR routes read (#592, #758): the live state, the dispatch (a merge), each workspace's machine (the repositories' origins, the
 * conflicted files), the PR review files and their event, and gh on the PR's machine (#1329), whatever auth.github says: the login the workers
 * open their PRs with. */
export interface PrRouteDeps extends Pick<TaskRouteDeps, 'requireLive' | 'dispatch' | 'machineFor'> {
  log: Pick<Logger, 'debug' | 'error' | 'info' | 'warn'>; // warn: a refused GitHub call (#849)
  prReviews: PrReviewStore;
  notifyPrReview(url: string): void; // the named `prReview` event on /events after every write
  github: GithubFor; // the reads, the writes over stdin and the diff's gh api call, bound to a PR by boundTo
  gitlab: GitlabAccess; // #1058: a GitLab host's account, which reads an MR's changes
  approvals: Pick<ApprovalMerger, 'finish'>; // #1240: how a merge that settles an approval ends it
  readModel?: RepoReadModel; // #187: the page's reads and the writes' answers; absent (setup mode, a failed open): the reads answer 503
}

/** What a merge on a PR's host takes (#1240): an approval's merge has no request, so it carries no more than this. */
export type MergeHostDeps = Pick<PrRouteDeps, 'github' | 'gitlab' | 'log' | 'readModel' | 'notifyPrReview'>;

/** `deps` with the gh of the machine `url`'s PR is on (#1329): bound once while the url is known, since a write names a node id only. Called
 * on a GitHub PR alone. ref: its listed repository, for a PR no record holds. */
export const boundTo = <D extends { github: GithubFor }>(deps: D, url: string, ref?: Pick<RepoRef, 'workspace'>): D & GithubClient => ({ ...deps, ...deps.github(url, ref) });

/** A failed GitHub read or write as its answer (#592): no PR, a moving head, an oversized diff, or GitHub's own message as a 502. gh prints
 * no token, so the message carries none. */
export function githubFailure(err: unknown): Refusal {
  if (err instanceof PrNotFound) return { status: HTTP_NOT_FOUND, message: err.message };
  if (err instanceof GitHubUnreachable) return { status: HTTP_SERVICE_UNAVAILABLE, message: UNREACHABLE_MESSAGE };
  if (err instanceof GitlabUnreachable) return { status: HTTP_SERVICE_UNAVAILABLE, message: GITLAB_UNREACHABLE_MESSAGE };
  if (err instanceof HeadMoved) return { status: HTTP_CONFLICT, message: HEAD_MOVED_MESSAGE };
  if (err instanceof DiffTooLarge) return { status: HTTP_TOO_LARGE, message: TOO_LARGE_MESSAGE };
  if (isUnavailable(err)) return { status: HTTP_CONFLICT, message: err.message, code: MachineError.UNAVAILABLE }; // #1329: the PR's distro, not GitHub
  return { status: HTTP_BAD_GATEWAY, message: errorMessage(err) };
}

/** githubFailure's answer (#849): a 502 first leaves the host's message in hive.log under `subject` (`pr #<n>`, or `pulls <owner>/<name>`), since
 * http.error carries no body (#742). gh prints no token, and GitLab's words come with theirs cut out (#1059), so the line carries none. */
export function githubRefusal(deps: Pick<PrRouteDeps, 'log'>, res: Response, err: unknown, subject: string, what: 'read' | 'write' = 'read', host = GITHUB_HOST): void {
  const refusal = githubFailure(err);
  const name = host === GITHUB_HOST ? 'GitHub' : 'GitLab';
  if (refusal.status === HTTP_BAD_GATEWAY) deps.log.warn(`${subject}: ${name} refused the ${what}: ${refusal.message.replace(/\s+/g, ' ')}`); // one line: a host echoes names (a ref) that may hold a newline
  refuseWithCode(res, refusal);
}

/** The repository a route's :host and :repository name (#758, #1045 decision 7: both exactly): one GET /repositories lists, #757's guard, with
 * its ref (#854: its role and pair) and the live config; undefined once its 404 is out. The Hive reads and writes the PRs of the repositories
 * it lists only. */
export async function listedRepository(deps: Pick<PrRouteDeps, 'requireLive' | 'machineFor'>, req: Request, res: Response): Promise<{ state: State; repository: string; ref: RepoRef; config: LiveView['runtime']['config'] } | undefined> {
  const live = deps.requireLive(res);
  if (!live) return undefined;
  const { host, repository } = req.params as { host: string; repository: string };
  const ref = (await listRepositories(live.runtime.config, live.state, deps.machineFor)).find((r) => r.host === host && r.repository === repository); // #932: each workspace on its machine
  if (ref) return { state: live.state, repository: ref.repository, ref, config: live.runtime.config };
  refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_REPOSITORY_MESSAGE });
  return undefined;
}

/** The PR a route names (#758): its link, its repository's ref and its number, the State and the live config it was named in, and the task
 * that holds it, when one does. */
export interface PrTarget { url: string; ref: RepoRef; number: number; state: State; config: LiveView['runtime']['config']; task?: Task }

/** The PR a route's :host, :repository and :number name, or undefined once the refusal is out: a malformed number 400, an unlisted repository
 * 404, a GitLab one 409 (#1045, decision 8) unless the route reads GitLab (#1056: the page and its checks). No task is needed: a PR without
 * one is read, reviewed and merged the same way. */
export async function prTarget(deps: Pick<PrRouteDeps, 'requireLive' | 'machineFor'>, req: Request, res: Response, options: { gitlab?: true } = {}): Promise<PrTarget | undefined> {
  const raw = req.params.number;
  if (typeof raw !== 'string' || !PR_NUMBER.test(raw)) {
    badRequest(res, NUMBER_MESSAGE);
    return undefined;
  }
  const listed = await listedRepository(deps, req, res);
  if (!listed) return undefined;
  if (listed.ref.host !== GITHUB_HOST && options.gitlab !== true) return void refuse(res, { status: HTTP_CONFLICT, message: GITLAB_NOT_READ_MESSAGE });
  const number = Number(raw);
  const url = buildPrLink({ host: listed.ref.host, repository: listed.repository, number });
  const task = taskOfPr(listed.state, url);
  return { url, ref: listed.ref, number, state: listed.state, config: listed.config, ...(task === undefined ? {} : { task }) };
}

/** #207's event with no wait for the poll, then the approve of a task still awaiting the approval it awaited as the merge came in, once the merge
 * closes its last open PR (#261): only in a stage whose approval merges, with no task left to create (#1240); in any other the merge is recorded
 * and the task keeps awaiting. Read again after the event, since the merge may have moved the task (#1182), as may the poll or the user while it was
 * out: an approval of the stage it entered is not this one. Both hosts' merges run it (#1061). */
export async function markMerged(deps: Pick<PrRouteDeps, 'dispatch' | 'requireLive' | 'approvals'>, res: Response, url: string, task: Task): Promise<void> {
  const id = task.item.itemId;
  const before = deps.requireLive(res);
  if (!before) return;
  const asked = activityOf(before.state, id)?.approval?.since;
  await deps.dispatch({ type: 'prStates', states: [{ url, state: 'merged' }] });
  const live = deps.requireLive(res);
  if (!live || asked === undefined) return;
  const awaiting = activityOf(live.state, id);
  const now = live.state.tasks.find((t) => t.item.itemId === id);
  const settled = prsOf(live.state, id).every((pr) => pr.state !== 'open');
  if (now === undefined || awaiting?.approval?.since !== asked || now.stage !== task.stage || !settled) return;
  if (approvalMerges(live.state, now) && !awaitsCreation(live.state, now, live.runtime.config)) await deps.approvals.finish(awaiting.id); // no PR is left, so it only ends the stage
}

/** #849: a merge that finds the PR already merged (a second click, or a first merge whose follow-up failed) counts as this one: what the user
 * asked is true, so the task is approved as a merge from the Hive approves it, no merge goes out, and the answer is prReview and ok. One the
 * Hive already held merged as the route read it is counted already, and may have moved the task to an approval nobody answered: it approves nothing
 * (#1182). Both hosts' (#1061). */
export async function countMerged(deps: Pick<PrRouteDeps, 'dispatch' | 'requireLive' | 'approvals' | 'log' | 'notifyPrReview'>, res: Response, found: PrTarget): Promise<void> {
  deps.log.info(`pr #${prNumber(found.url)} already merged, counted as merged`);
  const isCounted = found.task !== undefined && prsOf(found.state, found.task.item.itemId).some((pr) => pr.url === found.url && pr.state === 'merged');
  if (found.task !== undefined && !isCounted) await markMerged(deps, res, found.url, found.task);
  deps.notifyPrReview(found.url);
  res.json({ ok: true });
}

/** A host's merge as the PR page's answer (#592, #1061): refused or failed, its refusal; else #592's rule on a task's PR (a PR with no task only
 * merges), the new PR published and ok. */
export async function answerMerge(deps: PrRouteDeps, res: Response, found: PrTarget, outcome: MergeOutcome): Promise<void> {
  if (outcome.kind === 'already') return countMerged(deps, res, found);
  if (outcome.kind === 'refused') return refuse(res, outcome.refusal);
  if (outcome.kind === 'failed') return githubRefusal(deps, res, outcome.err, `pr #${found.number}`, outcome.what, found.ref.host);
  if (found.task !== undefined) await markMerged(deps, res, found.url, found.task);
  await outcome.publish();
  res.json({ ok: true });
}

// The refetch of the ref's host (#1056): GitHub's, or the GitLab MR page's under that host's account
const refetchOf = (reading: Reading, host: string): ((repository: string, number: number) => Promise<RefetchOutcome>) =>
  (host === GITHUB_HOST ? (repository, number) => reading.model.refetch(repository, number) : (repository, number) => reading.model.refetchGitlab(host, repository, number));

// The PR's fields from the model (#497), as #181's issue page: a stored PR at once, its refetch started and not awaited (the loop logs a failure,
// a change comes back as a readModel event); a PR the model lacks waits for the refetch, so one the sync has not reached yet is no 404
async function prFields(reading: Reading, found: PrTarget): Promise<{ data: StoredPr } | { refusal: Refusal }> {
  const { host, repository } = found.ref;
  const { number } = found;
  const refetch = refetchOf(reading, host);
  const stored = (): StoredPr | undefined => {
    const page = reading.model.db.prPage(reading.source, repository, number);
    return page === undefined ? undefined : prDataOf(page, sourceLogin(reading.source), host);
  };
  const now = stored();
  if (now !== undefined) {
    void refetch(repository, number); // never rejects: the loop logs its failure
    return { data: now };
  }
  const outcome = await refetch(repository, number);
  const late = outcome === 'gone' ? undefined : stored();
  if (late !== undefined) return { data: late };
  if (outcome === 'failed' || outcome === 'skipped') return { refusal: { status: HTTP_SERVICE_UNAVAILABLE, message: host === GITHUB_HOST ? UNREACHABLE_MESSAGE : GITLAB_UNREACHABLE_MESSAGE } };
  return { refusal: githubFailure(new PrNotFound()) };
}

// The conflicted files of a PR in conflict (#758), from its task's worktree; none on any other PR, without a task or without a worktree
async function conflictsOf(deps: PrRouteDeps, found: PrTarget, data: Pick<PrData, 'mergeState' | 'baseRef' | 'head'>): Promise<string[] | undefined> {
  if (data.mergeState !== 'conflicts' || found.task === undefined) return undefined;
  const live = activityOf(found.state, found.task.item.itemId);
  if (live?.worktree === undefined || live.worktreeGone) return undefined;
  const remote = workspaceBase(found.config, taskWorkspace(found.config, found.task)).remote; // #854: the PR's base is on the base remote
  return conflictedFiles(deps.machineFor(live), live.worktree, data.baseRef, data.head, deps.log, remote);
}

/** The PR's file as stored (#592), or undefined once its 500 is out. */
export async function readPrFile(deps: Pick<PrRouteDeps, 'prReviews'>, res: Response, url: string): Promise<PrReviewFile | undefined> {
  try {
    return await deps.prReviews.read(url);
  } catch (err) {
    refuse(res, { status: HTTP_SERVER_ERROR, message: errorMessage(err) });
    return undefined;
  }
}

/** A review the host took (#592, #1060): the drafts it carried cleared. A failed clear is logged, never a 500, or the UI's retry would post the
 * review twice; the drafts stay and show again. */
export async function clearSentDrafts(deps: Pick<PrRouteDeps, 'prReviews' | 'log'>, url: string, drafts: PrDraft[]): Promise<void> {
  try {
    await deps.prReviews.update(url, (current) => clearSubmitted(current, drafts.map((d) => d.id)));
  } catch (err) {
    deps.log.error(`pr review #${prNumber(url)}: the review was sent but its file could not be cleared (${err instanceof Error ? err.name : 'error'})`);
  }
}

/** An edit of the PR's file, its prReview event, then `answer` (#592); false once a store failure answered 500. */
export async function writePrFile(deps: Pick<PrRouteDeps, 'prReviews' | 'notifyPrReview'>, res: Response, url: string, edit: (file: PrReviewFile) => PrReviewFile, answer: unknown = { ok: true }): Promise<boolean> {
  try {
    await deps.prReviews.update(url, edit);
  } catch (err) {
    refuse(res, { status: HTTP_SERVER_ERROR, message: errorMessage(err) });
    return false;
  }
  deps.notifyPrReview(url);
  res.json(answer);
  return true;
}

const bodyOf = (req: Request): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;

// GET …/pulls/:number (the fields, from the model), …/changes (the diff and the rest, GitHub's) and the review file. Only the latest changes
// read of a PR drops marks: an older one finishing late would drop a mark made against a newer diff.
function registerReadRoutes(app: Express, deps: PrRouteDeps): ChangesReader {
  const changes = changesReaderOf(deps);
  app.get(PR_ROUTE, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    const reading = found && (await readingOf(deps, res, found.ref));
    if (!found || !reading) return;
    const read = await prFields(reading, found);
    if ('refusal' in read) return refuse(res, read.refusal);
    try {
      const conflicts = await conflictsOf(deps, found, read.data);
      res.json(conflicts === undefined ? read.data : { ...read.data, conflicts });
    } catch (err) {
      githubRefusal(deps, res, err, `pr #${found.number}`);
    }
  });
  // #497: the diff, the threads, the compare and the times, apart from the fields; a GitLab MR's too (#1058). Only the latest read drops marks
  app.get(`${PR_ROUTE}/changes`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    const reading = found && (await readingOf(deps, res, found.ref));
    if (!found || !reading) return;
    try {
      const { changes: answer, isLatest } = await changes.read(reading, found.url, req.query.fresh === '1', deps.github(found.url, found.ref));
      res.json(answer);
      if (isLatest()) await dropStale(deps, found.url, answer.files);
    } catch (err) {
      githubRefusal(deps, res, err, `pr #${prNumber(found.url)}`);
    }
  });
  app.get(`${PR_ROUTE}/review`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res);
    if (!found) return;
    const file = await readPrFile(deps, res, found.url);
    if (file) res.json(file);
  });
  return changes;
}

// revisado and adicionar à revisão (#592); the review's summary is sent with it, never stored (#758)
function registerFileRoutes(app: Express, deps: PrRouteDeps): void {
  app.post(`${PR_ROUTE}/reviewed`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res);
    if (!found) return;
    const { path, hash, reviewed } = bodyOf(req);
    if (!isPath(path) || !isHash(hash) || typeof reviewed !== 'boolean') return badRequest(res, MARK_MESSAGE);
    await writePrFile(deps, res, found.url, (file) => markPrReviewed(file, { path, hash }, reviewed));
  });
  app.post(`${PR_ROUTE}/drafts`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res);
    if (!found) return;
    const anchor = parseLineAnchor(bodyOf(req).anchor);
    const text = prTextOf(bodyOf(req).text);
    if (!anchor || text === undefined) return badRequest(res, DRAFT_MESSAGE);
    const draft = { id: randomUUID(), anchor, text };
    await writePrFile(deps, res, found.url, (file) => addPrDraft(file, draft), { id: draft.id });
  });
}

// The draft a route names, or undefined once its 404 or 500 is out
async function draftOf(deps: PrRouteDeps, req: Request, res: Response, url: string): Promise<string | undefined> {
  const file = await readPrFile(deps, res, url);
  const draft = file?.drafts.find((d) => d.id === req.params.draft);
  if (file && !draft) refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_DRAFT_MESSAGE });
  return draft?.id;
}

// editar and a draft sent now or dropped (#592)
function registerDraftEdits(app: Express, deps: PrRouteDeps): void {
  app.put(`${PR_ROUTE}/drafts/:draft`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res);
    if (!found) return;
    const text = prTextOf(bodyOf(req).text);
    if (text === undefined) return badRequest(res, TEXT_MESSAGE);
    const id = await draftOf(deps, req, res, found.url);
    if (id !== undefined) await writePrFile(deps, res, found.url, (file) => updatePrDraft(file, id, text));
  });
  app.delete(`${PR_ROUTE}/drafts/:draft`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res);
    if (!found) return;
    const id = await draftOf(deps, req, res, found.url);
    if (id !== undefined) await writePrFile(deps, res, found.url, (file) => removePrDraft(file, id));
  });
}

// The checks the open page reloads on a readModel event (#758, #187): from the model, no call to the host
function registerChecksRoute(app: Express, deps: PrRouteDeps): void {
  app.get(`${PR_ROUTE}/checks`, async (req: Request, res: Response) => {
    const found = await prTarget(deps, req, res, { gitlab: true });
    const reading = found && (await readingOf(deps, res, found.ref));
    if (!found || !reading) return;
    const page = reading.model.db.prPage(reading.source, found.ref.repository, found.number);
    if (page === undefined) return refuse(res, githubFailure(new PrNotFound()));
    const { checks, mergeState, updatedAt } = prDataOf(page, sourceLogin(reading.source), found.ref.host);
    const answer: PrChecksRead = { mergeState, updatedAt, ...(checks === undefined ? {} : { checks }) };
    res.json(answer);
  });
}

/** The PR page's reads, its review file and its checks (#592, #758, #187): every route names the PR by its repository and number. */
export function registerPrRoutes(app: Express, deps: PrRouteDeps): ChangesReader {
  const changes = registerReadRoutes(app, deps);
  registerFileRoutes(app, deps);
  registerDraftEdits(app, deps);
  registerChecksRoute(app, deps);
  return changes;
}
