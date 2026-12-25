import type { Express, Request, Response } from 'express';
import { workspaceByName } from './config.js';
import type { GithubOn } from './github-on.js';
import { inBackoff } from './polling.js';
import { comment, type CommentAnswer, editIssue, IssueChanged, type IssueEdit, setLabels, UnknownLabel } from './repos/github-repos.js';
import { issueUrl, taskOfIssue } from './repos/issue-task.js';
import type { Logger } from './log.js';
import type { ReadModel, SyncKind } from './read-model/db.js';
import type { ReadModelLoop } from './read-model/loop.js';
import { commentFromGql, issueFromGql } from './read-model/normalize.js';
import { applyWriteAnswer, type WriteAnswer } from './read-model/write-answer.js';
import { issuePageOf, issuesOf, prsOf, summaryOf } from './read-model/views.js';
import { PR_STATES } from './pull-requests.js';
import { listRepositories, type RepoRef } from './repos/repositories.js';
import type { GqlJson } from './sources/github-gql.js';
import { quotaFrom } from './sources/github-pages.js';
import type { GhRateLimit } from './sources/github-queries.js';
import { type Config, LOCAL_MACHINE, type MachineId, type RepoIssues, type SourceQuota, type State } from './types.js';
import type { MachineFor } from './machine.js';
import { GITHUB_HOST } from './repo-host.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;
const MODEL_CLOSED_MESSAGE = 'the read model is not open yet';
const NO_LOGIN_MESSAGE = 'no GitHub login';
const UNREACHABLE_MESSAGE = 'could not reach GitHub';
export const TITLE_MAX = 256; // GitHub's own cap on an issue or a PR title
export const BODY_MAX = 65_536; // GitHub's own cap on an issue body or a comment
const EDIT_MESSAGE = `title (1 to ${TITLE_MAX} characters) or body (up to ${BODY_MAX}), and the updatedAt the page read`;
const LABELS_MESSAGE = 'add and remove must be lists of label names';
const COMMENT_MESSAGE = `body must be 1 to ${BODY_MAX} characters`;
const STATE_MESSAGE = 'state must be open or closed';
const PR_STATE_MESSAGE = 'state must be open, merged or closed';
const NUMBER_MESSAGE = 'number must be an issue number';
const UNKNOWN_REPOSITORY_MESSAGE = 'repository is not one the Hive lists';
/** A GitLab repository's issue page and issue writes (#1045, decision 8) until #792, and its PR page until #1056, shown as any route error is. */
export const GITLAB_NOT_READ_MESSAGE = 'GitLab issues and PR pages are not read yet';
const STATES: readonly RepoIssues['state'][] = ['open', 'closed'];
const ISSUE_NUMBER = /^[1-9]\d{0,9}$/;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_BAD_GATEWAY = 502; // GitHub refused a read or a write the UI asked for
const QUOTA_MESSAGE = 'GitHub quota is low';

/** What the repository routes need (#757). */
export interface RepoRouteDeps {
  requireLive(res: Response): { state: State; runtime: { config: Pick<Config, 'comb' | 'gitlabHosts'> } } | undefined; // #1045: the list reads the GitLab hosts
  machineFor: MachineFor; // #932: each workspace's git remote get-url, on its machine, on each request
  githubOn: GithubOn; // the writes' GraphQL (gh api graphql --input -) on the repository's machine (#1329): its login, as the PR page's writes (#592, #758); a repository is no source's
  poll(names: string[]): Promise<void>; // /sources/refresh's path, for these sources only: after a write on a task's issue
  log: Pick<Logger, 'error'>;
  readModel?: RepoReadModel; // absent: the daemon could not open the model, or setup mode (#181)
}

/** What the read routes answer from (#181), and where a write's answer goes (#183): the model, whose rows a ref reads (#1055: its host's
 * GitHub login or GitLab account), the issue page's refetch (#1056: and a GitLab MR page's refetch) and the readModel event. */
export interface RepoReadModel {
  db: ReadModel; source(ref: Pick<RepoRef, 'host'>): Promise<string | undefined>; refetch: ReadModelLoop['refetch']; refetchGitlab: ReadModelLoop['refetchGitlab'];
  notify(repository: string, kinds: SyncKind[]): void;
}

interface Refusal { status: number; message: string }

// A failure as its answer (#757): an unknown label is a 400, an issue changed since the page read it is a 409; GitHub's refusal a 502 with its words
function refusalOf(err: unknown): Refusal {
  if (err instanceof UnknownLabel) return { status: HTTP_BAD_REQUEST, message: err.message };
  if (err instanceof IssueChanged) return { status: HTTP_CONFLICT, message: err.message };
  return { status: HTTP_BAD_GATEWAY, message: err instanceof Error ? err.message : String(err) };
}

const refuse = (res: Response, refusal: Refusal): void => {
  res.status(refusal.status).json({ error: refusal.message });
};

// One machine's writes (#1329): its GraphQL, which keeps its last quota reading. Two machines may be two logins, so neither's reading stops the other
interface Writer { gql: GqlJson; quota(): SourceQuota | undefined }
// What every route shares: the deps and each machine's writer. The readings are in memory: lost on restart, and with none yet every write goes
interface RepoContext { deps: RepoRouteDeps; writerOn(machine: MachineId): Writer }

function contextOf(deps: RepoRouteDeps): RepoContext {
  const quotas = new Map<MachineId, SourceQuota>();
  const writerOn = (machine: MachineId): Writer => ({
    quota: () => quotas.get(machine),
    gql: async (query, variables) => {
      const data = await deps.githubOn(machine).gqlJson(query, variables);
      const quota = quotaFrom((data as { rateLimit?: GhRateLimit | null } | null)?.rateLimit);
      if (quota !== undefined) quotas.set(machine, quota);
      return data;
    },
  });
  return { deps, writerOn };
}

// The live state and the repositories it lists, or undefined once the refusal is out: no config (requireLive's 409)
async function listed(ctx: RepoContext, res: Response): Promise<{ state: State; config: Pick<Config, 'comb'>; refs: RepoRef[] } | undefined> {
  const live = ctx.deps.requireLive(res);
  if (!live) return undefined;
  const { config } = live.runtime;
  return { state: live.state, config, refs: await listRepositories(config, live.state, ctx.deps.machineFor) };
}

// The repository a route's :host and :repository name (#1045, decision 7: both exactly, the path decoded from its one segment), one
// listRepositories gives, with its ref (#186: an original's role and pair), or undefined once the 404 is out: the Hive's login reads and
// writes only the repositories the Hive lists, and a host it does not list is no different from a repository it does not list
async function named(ctx: RepoContext, req: Request, res: Response): Promise<{ state: State; config: Pick<Config, 'comb'>; repository: string; ref: RepoRef } | undefined> {
  const found = await listed(ctx, res);
  if (!found) return undefined;
  const { host, repository } = req.params as { host: string; repository: string };
  const ref = found.refs.find((r) => r.host === host && r.repository === repository);
  if (ref !== undefined) return { state: found.state, config: found.config, repository: ref.repository, ref };
  refuse(res, { status: HTTP_NOT_FOUND, message: UNKNOWN_REPOSITORY_MESSAGE });
  return undefined;
}

// A GitLab repository's issue lists until #792 (#1045, decision 8): their empty shapes, never the GitHub rows of the same path
const noIssues = (state: RepoIssues['state']): RepoIssues => ({ state, total: 0, issues: [], truncated: false, syncedAt: null });

// A ref off GitHub, for what GitLab does not read yet (#1045, decision 8; #1055 reads its PR list): a list answers `empty`, anything else
// the 409; true once it answered
function answeredGitlab(res: Response, ref: RepoRef, empty?: unknown): boolean {
  if (ref.host === GITHUB_HOST) return false;
  if (empty === undefined) refuse(res, { status: HTTP_CONFLICT, message: GITLAB_NOT_READ_MESSAGE });
  else res.json(empty);
  return true;
}

// A write's repository (#1045): named, and on GitHub, with the gh of its workspace's machine (#1329), whose login the write goes with
async function namedWrite(ctx: RepoContext, req: Request, res: Response): Promise<Omit<Target, 'number'> | undefined> {
  const found = await named(ctx, req, res);
  if (!found || answeredGitlab(res, found.ref)) return undefined;
  const machine = workspaceByName(found.config, found.ref.workspace)?.machine ?? LOCAL_MACHINE;
  return { state: found.state, repository: found.repository, on: ctx.writerOn(machine) };
}

// The route's :number, a positive integer, or undefined
function numberOf(req: Request): number | undefined {
  const raw = req.params.number;
  // the raw text, not Number(): 1e2, 0x10 and 01 all parse to an integer yet name no issue the URL spells
  return typeof raw === 'string' && ISSUE_NUMBER.test(raw) ? Number(raw) : undefined;
}

/** An edit's body (#757, #758): the updatedAt the page read, and a non-empty title of up to TITLE_MAX characters or a body of up to BODY_MAX, or both; an issue's or a PR's. */
export function editOf(raw: unknown): { edit: IssueEdit; updatedAt: string } | undefined {
  const { title, body, updatedAt } = (raw ?? {}) as Record<string, unknown>;
  if (typeof updatedAt !== 'string' || (title === undefined && body === undefined)) return undefined;
  if (title !== undefined && (typeof title !== 'string' || title.trim() === '' || title.length > TITLE_MAX)) return undefined;
  if (body !== undefined && (typeof body !== 'string' || body.length > BODY_MAX)) return undefined;
  return { edit: { ...(title === undefined ? {} : { title }), ...(body === undefined ? {} : { body }) }, updatedAt };
}

const isNames = (value: unknown): value is string[] => Array.isArray(value) && value.every((name) => typeof name === 'string');
const bodyOf = (req: Request): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;

interface Target { state: State; repository: string; number: number; on: Writer }

// After a write on an issue that is a task of a source: that source polled, so the flow shows the new title or labels at once (#757)
async function pollOwner(ctx: RepoContext, { state, repository, number }: Target): Promise<void> {
  const source = taskOfIssue(state.tasks, issueUrl(repository, number))?.item.source;
  if (source !== undefined) await ctx.deps.poll([source]);
}

// A write's confirmed answer as rows, under the source the reads use: the source is read only once GitHub took the write (#183)
export type AnswerOf = (source: string) => WriteAnswer;

const issueAnswer = (repository: string, issue: unknown): AnswerOf => (source) => ({ issues: [issueFromGql(source, repository, issue)] });

// The comment's row goes under the node id of the issue the same answer brings
const commentAnswer = (repository: string, answer: CommentAnswer): AnswerOf => (source) => {
  const issue = issueFromGql(source, repository, answer.issue);
  return { issues: [issue], comments: [commentFromGql(source, repository, issue.nodeId, answer.comment)] };
};

/** A write's answer into the read model, so the next GET shows it (#183, #187). GitHub already took the write: a failure here (a malformed
 * answer, the store) is only logged, and the next round brings the row. No model or no login: nothing stored, the sync catches up. Shared by
 * the issue page's writes and the PR page's. */
export async function storeWriteAnswer(deps: Pick<RepoRouteDeps, 'readModel' | 'log'>, repository: string, answerOf: AnswerOf | undefined): Promise<void> {
  const model = deps.readModel;
  if (model === undefined || answerOf === undefined) return;
  try {
    const source = await model.source({ host: GITHUB_HOST }); // every write is GitHub's, with its login (#757)
    if (source !== undefined) applyWriteAnswer(model, repository, answerOf(source));
  } catch (err) {
    deps.log.error(`repositories: the answer of a write on ${repository} was not stored: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// A write's answer: { ok: true } once GitHub took it and its answer is in the read model (#183); the poll when `pollAfter` runs after the
// answer, so a slow or failing poll never turns a write GitHub took into a refusal; its failure the refusal it maps to
async function write(ctx: RepoContext, res: Response, target: Target, run: () => Promise<AnswerOf | undefined>, pollAfter: boolean): Promise<void> {
  if (inQuotaBackoff(target.on, res)) return;
  let answerOf: AnswerOf | undefined;
  try {
    answerOf = await run();
  } catch (err) {
    return refuse(res, refusalOf(err));
  }
  await storeWriteAnswer(ctx.deps, target.repository, answerOf);
  res.json({ ok: true });
  if (pollAfter) {
    pollOwner(ctx, target).catch((err: unknown) => {
      ctx.deps.log.error(`repositories: the poll after a write on ${target.repository}#${target.number} failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
}

// The issue page's writes (#757), each straight to GitHub with the login of the repository's machine, the body checked before GitHub is asked; each answer upserted into the read model (#183)
function registerWriteRoutes(app: Express, ctx: RepoContext): void {
  app.post('/repositories/:host/:repository/issues/:number', async (req: Request, res: Response) => {
    const number = numberOf(req);
    const body = editOf(req.body);
    if (number === undefined || body === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: EDIT_MESSAGE });
    const found = await namedWrite(ctx, req, res);
    if (found) await write(ctx, res, { ...found, number }, async () => issueAnswer(found.repository, await editIssue(found.on.gql, found.repository, number, body.edit, body.updatedAt)), true);
  });
  app.post('/repositories/:host/:repository/issues/:number/labels', async (req: Request, res: Response) => {
    const number = numberOf(req);
    const { add, remove } = bodyOf(req);
    if (number === undefined || !isNames(add) || !isNames(remove)) return refuse(res, { status: HTTP_BAD_REQUEST, message: LABELS_MESSAGE });
    const found = await namedWrite(ctx, req, res);
    if (!found) return;
    await write(ctx, res, { ...found, number }, async () => {
      const labelable = await setLabels(found.on.gql, found.repository, number, add, remove);
      return labelable === undefined ? undefined : issueAnswer(found.repository, labelable); // nothing sent: nothing to store
    }, true);
  });
  // A comment changes nothing the flow shows: no poll
  app.post('/repositories/:host/:repository/issues/:number/comments', async (req: Request, res: Response) => {
    const number = numberOf(req);
    const { body } = bodyOf(req);
    if (number === undefined || typeof body !== 'string' || body.trim() === '' || body.length > BODY_MAX) return refuse(res, { status: HTTP_BAD_REQUEST, message: COMMENT_MESSAGE });
    const found = await namedWrite(ctx, req, res);
    if (found) await write(ctx, res, { ...found, number }, async () => commentAnswer(found.repository, await comment(found.on.gql, found.repository, number, body)), false);
  });
}

// The writes' GraphQL backoff (#757): under QUOTA_RESERVE_RATIO of the limit before its reset a write is refused; the reads make no GraphQL call (#181)
function inQuotaBackoff(on: Writer, res: Response): boolean {
  const quota = on.quota();
  if (!inBackoff({ quota }, Date.now())) return false;
  res.status(HTTP_TOO_MANY_REQUESTS).json({ error: QUOTA_MESSAGE, resetsAt: quota?.resetsAt });
  return true;
}

export interface Reading { model: RepoReadModel; source: string }

// The 503 of a ref whose host has no login (#1055): GitHub's as before, a GitLab host's naming it and where to connect one
const noSourceMessage = (host: string): string => (host === GITHUB_HOST ? NO_LOGIN_MESSAGE : `no GitLab account for ${host}: connect one in Settings`);

// Whose rows a host's refs read, or undefined: no login, or a lookup that failed. The failure's text stays in the log: a store error may name a path
async function sourceOrNone(deps: Pick<RepoRouteDeps, 'log'>, model: RepoReadModel, host: string): Promise<string | undefined> {
  try {
    return await model.source({ host });
  } catch (err) {
    deps.log.error(`repositories: the read model's source could not be read: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** The read model and whose rows to read for the ref's host, or undefined once the 503 is out: a read never falls back to the host (#181).
 * Shared with the PR page (#187). */
export async function readingOf(deps: Pick<RepoRouteDeps, 'readModel' | 'log'>, res: Response, ref: Pick<RepoRef, 'host'>): Promise<Reading | undefined> {
  const model = deps.readModel;
  if (model === undefined) return void refuse(res, { status: HTTP_SERVICE_UNAVAILABLE, message: MODEL_CLOSED_MESSAGE });
  const source = await sourceOrNone(deps, model, ref.host);
  if (source === undefined) return void refuse(res, { status: HTTP_SERVICE_UNAVAILABLE, message: noSourceMessage(ref.host) });
  return { model, source };
}

type Named = { state: State; repository: string; ref: RepoRef };
type NamedReading = Reading & { repository: string; ref: RepoRef };

// A named repository's reading (#181), under its own host's source (#1055)
async function readingFor(ctx: RepoContext, res: Response, found: Named): Promise<NamedReading | undefined> {
  const reading = await readingOf(ctx.deps, res, found.ref);
  return reading ? { ...reading, repository: found.repository, ref: found.ref } : undefined;
}

// A read's repository and the model to read it from (#181); a GitLab ref answers `empty`, or the 409 when none is given (#1045)
async function namedReading(ctx: RepoContext, req: Request, res: Response, empty?: unknown): Promise<NamedReading | undefined> {
  const found = await named(ctx, req, res);
  if (!found || answeredGitlab(res, found.ref, empty)) return undefined;
  return readingFor(ctx, res, found);
}

// The issue page (#181): a stored row at once, its refetch started and not awaited (the loop logs a failure; a change comes back as a
// readModel event); a missing one waits for the refetch, so an issue the sync has not reached yet is no 404
async function issuePage(res: Response, reading: NamedReading, number: number): Promise<void> {
  const { model, source, repository } = reading;
  const stored = issuePageOf(model.db, source, repository, number);
  if (stored !== undefined) {
    void model.refetch(repository, number);
    res.json(stored);
    return;
  }
  const outcome = await model.refetch(repository, number);
  // a round may have stored it meanwhile: only a row still missing is refused
  const page = outcome === 'gone' ? undefined : issuePageOf(model.db, source, repository, number);
  if (page !== undefined) {
    res.json(page);
    return;
  }
  if (outcome === 'failed' || outcome === 'skipped') return refuse(res, { status: HTTP_SERVICE_UNAVAILABLE, message: UNREACHABLE_MESSAGE });
  refuse(res, { status: HTTP_NOT_FOUND, message: `issue not found: ${repository}#${number}` });
}

// GET /repositories and a repository's issues, page, labels and PRs (#757, #186), from the read model alone (#181)
function registerReadRoutes(app: Express, ctx: RepoContext): void {
  // #1055: one source per host; a host with none answers its refs' defaults, so a missing GitLab account never hides the GitHub repositories,
  // nor the other way round. Only a closed model is a 503
  app.get('/repositories', async (_req: Request, res: Response) => {
    const found = await listed(ctx, res);
    if (!found) return;
    const model = ctx.deps.readModel;
    if (model === undefined) return refuse(res, { status: HTTP_SERVICE_UNAVAILABLE, message: MODEL_CLOSED_MESSAGE });
    const hosts = [...new Set(found.refs.map((ref) => ref.host))];
    const sources = new Map(await Promise.all(hosts.map(async (host) => [host, await sourceOrNone(ctx.deps, model, host)] as const)));
    res.json(found.refs.map((ref) => summaryOf(model.db, sources.get(ref.host), ref)));
  });
  app.get('/repositories/:host/:repository/issues', async (req: Request, res: Response) => {
    const state = STATES.find((s) => s === req.query.state);
    if (state === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: STATE_MESSAGE });
    const reading = await namedReading(ctx, req, res, noIssues(state));
    if (reading) res.json(issuesOf(reading.model.db, reading.source, reading.repository, state));
  });
  app.get('/repositories/:host/:repository/issues/:number', async (req: Request, res: Response) => {
    const number = numberOf(req);
    if (number === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: NUMBER_MESSAGE });
    const reading = await namedReading(ctx, req, res);
    if (reading) await issuePage(res, reading, number);
  });
  app.get('/repositories/:host/:repository/labels', async (req: Request, res: Response) => {
    const reading = await namedReading(ctx, req, res, []);
    if (reading) res.json(reading.model.db.labels(reading.source, reading.repository));
  });
  // #186: no GitHub call; an original lists only the login's PRs, as the search's author:@me did. #1055: a GitLab ref reads its host's rows
  app.get('/repositories/:host/:repository/pulls', async (req: Request, res: Response) => {
    const state = PR_STATES.find((s) => s === req.query.state);
    if (state === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: PR_STATE_MESSAGE });
    const found = await named(ctx, req, res);
    const reading = found && (await readingFor(ctx, res, found));
    if (reading) res.json(prsOf(reading.model.db, reading.source, reading.ref, state));
  });
}

/** The repositories' routes (#757): read from the read model (#181), written with the gh login of the repository's machine (#757, #1329). */
export function registerRepoRoutes(app: Express, deps: RepoRouteDeps): void {
  const ctx = contextOf(deps);
  registerReadRoutes(app, ctx);
  registerWriteRoutes(app, ctx);
}
