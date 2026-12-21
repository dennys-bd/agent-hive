import { jiraCredential } from '../credentials.js';
import type { Logger } from '../log.js';
import { POLL_INTERVAL_MS, QUOTA_RESERVE_RATIO } from '../polling.js';
import type { RepoRef } from '../repos/repositories.js';
import { gitlabReadAccess, type ReadAccess } from './access.js';
import type { ReadModel, SyncKind } from './db.js';
import { pollOne, syncPulls } from './pulls.js';
import { isReconcileDue, reconcile, refetchIssue, stampReconcile, type RefetchDeps } from './reconcile.js';
import { syncAssignees, syncIssueTypes, syncLabels, syncMilestones, syncRepo } from './repo-scopes.js';
import type { RestGet, RestQuota } from './rest.js';
import { EMPTY_REPORT, joined, mergeReports, PartialSyncError, SyncStopped, syncScope, type SyncDeps, type SyncReport } from './sync.js';
import type { ReportRetry } from '../source-errors.js';
import { jiraFetch } from '../sources/jira-fetch.js';
import type { JiraCall } from '../sources/jira-queries.js';
import { syncJira, type JiraRoundDeps, type JiraRoundSource } from './jira-round.js';
import { clickupRoundDepsOf, syncClickup, type ClickupRoundDeps, type ClickupRoundSource } from './clickup-round.js';
import { gitlabRoundOf, type GitlabRoundDeps } from './gitlab-round.js';
import { refetchGitlabPage } from './gitlab-details.js';

export { RECONCILE_EVERY_MS } from './reconcile.js';
export const REFETCH_COOLDOWN_MS = 10_000; // an issue page opened again within it reads the model, not GitHub

/** What a refetch did (#180): 2.2's issue page waits for it, so the caller needs the outcome. */
export type RefetchOutcome = 'changed' | 'unchanged' | 'gone' | 'failed' | 'skipped';

/** A repository's round: what it stored, and the error that ended it early, if one did. */
export interface RoundResult { report: SyncReport; error?: unknown; commentsBlocked?: true }

/** The readModel frame of /events (#180): a named event as review's, so no State reader takes it for one; the kinds let a view reload only for its own. */
export const readModelEvent = (repository: string, kinds: SyncKind[]): string =>
  `event: readModel\ndata: ${JSON.stringify({ type: 'readModel', repository, kinds })}\n\n`;

function reconcileDue(deps: SyncDeps, repository: string): boolean {
  return isReconcileDue(deps.db.scope(deps.source, repository, 'reconcile')?.syncedAt, deps.now());
}

interface Independent { report: SyncReport; errors: unknown[] }

type RepoScope = (deps: SyncDeps, repository: string) => Promise<SyncReport>;
/** The field editors' options (#282): what the round syncs after the repos row, and what the tab's refresh asks for now. */
export const OPTION_SCOPES: readonly RepoScope[] = [syncLabels, syncAssignees, syncMilestones, syncIssueTypes];
const ROUND_SCOPES: readonly RepoScope[] = [syncRepo, ...OPTION_SCOPES];

// The repo and option scopes (#181, #282) run first and each on its own: a fork with issues disabled answers 410 on the issues scope, and a failing
// repo scope must not keep the others from running. Only a stop ends the round here
async function repoScopes(deps: SyncDeps, repository: string, scopes: readonly RepoScope[] = ROUND_SCOPES): Promise<Independent> {
  let report = EMPTY_REPORT;
  const errors: unknown[] = [];
  for (const scope of scopes) {
    try {
      report = mergeReports(report, await scope(deps, repository));
    } catch (caught) {
      if (caught instanceof SyncStopped) break; // not a failure; the issues scope meets the stop next, and the earlier failures still reach the report
      errors.push(caught);
    }
  }
  return { report, errors };
}

/** One repository's round (#180): the repo scope and the option scopes (#181, #282, each independent of the rest), then issues, then comments (whose issues the first scope stored), then the full
 * listing when due, then its PRs (#186). A first round that read both issue scopes from null to their end already read everything: it counts as the listing. An issue scope that throws ends
 * the round there, keeping what the earlier one stored; its own place was never written. REST, but for the PR part's GraphQL batch: one call per 100 PRs whose updated_at moved. */
export async function syncRepository(deps: RefetchDeps, ref: RepoRef): Promise<RoundResult> {
  const { repository } = ref;
  let report = EMPTY_REPORT;
  let commentsBlocked = false;
  let scopesErrors: unknown[] = [];
  try {
    const scopes = await repoScopes(deps, repository);
    report = scopes.report;
    scopesErrors = scopes.errors;
    const issues = await syncScope(deps, repository, 'issues');
    report = mergeReports(report, issues);
    const comments = await syncScope(deps, repository, 'comments');
    report = mergeReports(report, comments);
    commentsBlocked = comments.blocked === true;
    if (issues.full && comments.full) stampReconcile(deps, repository);
    else if (reconcileDue(deps, repository)) report = mergeReports(report, await reconcile(deps, repository));
    const pulls = await syncPulls(deps, ref);
    report = mergeReports(report, pulls.report);
    const error = joined([...scopesErrors, ...pulls.errors]);
    return { report, ...(error === undefined ? {} : { error }), ...(commentsBlocked ? { commentsBlocked: true as const } : {}) };
  } catch (caught) {
    const partial = caught instanceof PartialSyncError;
    if (partial) report = mergeReports(report, caught.report);
    const error = partial ? caught.original : caught;
    // a stop is not a failure, but a repo or labels scope that failed before it still is
    const failures = error instanceof SyncStopped ? scopesErrors : [...scopesErrors, error];
    const failed = joined(failures);
    return { report, ...(failed === undefined ? {} : { error: failed }) };
  }
}

export interface ReadModelLoopDeps {
  db: ReadModel;
  access(): Promise<ReadAccess | undefined>; // the login auth.github names now, and its transports; none without a login
  repositories(): Promise<RepoRef[]>; // what listRepositories lists now, an original's role and pair included (#186); none before a config
  gitlabRepositories(): Promise<RepoRef[]>; // #1055: the listed refs on a GitLab host; none before a config
  jiraSources(): Promise<JiraRoundSource[]>; // #824: each jira member of the config now, with its retry wait; none before a config
  clickupSources(): Promise<ClickupRoundSource[]>; // #1251: each clickup member of the config now, with its retry wait; none before a config
  notify(repository: string, kinds: SyncKind[]): void; // the readModel event
  log: Pick<Logger, 'error' | 'warn' | 'debug'>;
  now?: () => Date;
  reportRetry: ReportRetry; // #812: a call the source rate limited reports its retry here; the Jira round's 429 (#824)
  jira?: Partial<Pick<JiraRoundDeps, 'credential' | 'call'>>; // #824: a test's fakes; absent, the stored login and jiraFetch, as SourceDeps.jira
  clickup?: Partial<Pick<ClickupRoundDeps, 'credential' | 'call'>>; // #1251: a test's fakes; absent, the stored login and clickupFetch
  gitlab?: Pick<GitlabRoundDeps, 'access'>; // #1055: a test's fake; absent, each host's stored account (gitlabReadAccess)
}

export interface ReadModelLoop {
  runOnce(): Promise<void>;
  kick(): void; // #959: a round now, or one right after the running one; several kicks during a round leave one
  refetch(repository: string, number: number, options?: { again?: boolean }): Promise<RefetchOutcome>; // again: past the cooldown (#187)
  refetchGitlab(host: string, repository: string, number: number, options?: { again?: boolean }): Promise<RefetchOutcome>; // #1056: a GitLab MR's page, under its host's account
  refreshOptions(repositories: string[]): Promise<void>; // #282: the tab's refresh: the option scopes of these repositories now; never rejects
  start(): void;
  stop(): Promise<void>; // resolves once the running round, every refetch and every options refresh in flight settled
}

interface LoopCore { now(): Date; access(): Promise<RefetchDeps | undefined>; inBackoff(): boolean }

const NO_LOGIN = 'read model: no GitHub login for auth.github: nothing syncs until there is one';
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// What a round and a refetch share: the access read per use (a Settings change or a new login takes the next one), the last quota reading
// of any answer, and the REST backoff it drives
function coreOf(deps: ReadModelLoopDeps): LoopCore {
  const now = deps.now ?? ((): Date => new Date());
  let quota: RestQuota | undefined;
  let warned = false;
  const keeping = (rest: RestGet): RestGet => async (path, etag) => {
    const answer = await rest(path, etag);
    quota = answer.quota ?? quota;
    return answer;
  };
  return {
    now,
    access: async () => {
      const access = await deps.access();
      if (access === undefined) {
        if (!warned) deps.log.error(NO_LOGIN); // once, until a login is back: a round every 30 s would repeat it
        warned = true;
        return undefined;
      }
      warned = false;
      return { db: deps.db, rest: keeping(access.rest), gql: access.gql, source: access.source, now };
    },
    // As the GraphQL backoff (polling.ts): what is left goes to the workers' own gh calls; the routes answer from the database meanwhile
    inBackoff: () => quota !== undefined && quota.remaining < quota.limit * QUOTA_RESERVE_RATIO && Date.parse(quota.resetsAt) > now().getTime(),
  };
}

// The Jira round's deps (#824): the loop's own, and the site's stored login and jiraFetch with its default credential reader
function jiraDepsOf(deps: ReadModelLoopDeps, core: LoopCore, isStopped: () => boolean): JiraRoundDeps {
  return {
    db: deps.db, notify: deps.notify, log: deps.log, now: core.now, reportRetry: deps.reportRetry, isStopped,
    credential: deps.jira?.credential ?? ((site: string) => jiraCredential(site)),
    call: deps.jira?.call ?? ((site: string): JiraCall => (path, init) => jiraFetch(site, path, init)),
  };
}

// GitHub's part of a round (#180), as it was: its REST backoff and a missing login stop only the repositories (#824)
function repositoriesRound(deps: ReadModelLoopDeps, core: LoopCore, isStopped: () => boolean): () => Promise<void> {
  async function syncOne(sync: RefetchDeps, ref: RepoRef): Promise<void> {
    const { repository } = ref;
    const { report, error, commentsBlocked } = await syncRepository({ ...sync, isStopped }, ref);
    deps.log.debug(`read model: ${repository} 200=${report.requests[200]} 304=${report.requests[304]} kinds=${report.kinds.join(',') || '-'}`);
    if (commentsBlocked === true) deps.log.debug(`read model: the comments of ${repository} wait for an issue not stored yet`); // a wedged scope shows here
    if (error !== undefined) deps.log.error(`read model: the sync of ${repository} failed: ${reasonOf(error)}`);
    if (report.kinds.length > 0) deps.notify(repository, report.kinds); // a partial round too: what it stored is in the model
  }
  return async () => {
    try {
      if (core.inBackoff()) return; // no login or listing read inside the backoff, as when runOnce held the whole round
      const repositories = await deps.repositories();
      if (repositories.length === 0) return; // before a config, or none on GitHub: no login read, no request
      const sync = await core.access();
      if (sync === undefined) return;
      for (const ref of repositories) {
        if (isStopped() || core.inBackoff()) return;
        await syncOne(sync, ref);
      }
    } catch (err) {
      deps.log.error(`read model: the round failed: ${reasonOf(err)}`);
    }
  };
}

// The GitLab round's and the GitLab refetch's deps (#1055, #1056): the loop's own, and each host's stored account unless a test gives one
const gitlabDepsOf = (deps: ReadModelLoopDeps, core: LoopCore, isStopped: () => boolean): GitlabRoundDeps => ({
  db: deps.db, notify: deps.notify, log: deps.log, now: core.now, isStopped, access: deps.gitlab?.access ?? ((host: string) => gitlabReadAccess(host)),
});

function roundsOf(deps: ReadModelLoopDeps, core: LoopCore, isStopped: () => boolean): { runOnce(): Promise<void>; kick(): void; running(): Promise<void> | undefined } {
  let round: Promise<void> | undefined;
  let pending = false; // #959: a kick during a round: one more right after it, however many kicks came
  const repositories = repositoriesRound(deps, core, isStopped);
  const jira = jiraDepsOf(deps, core, isStopped);
  const clickup = clickupRoundDepsOf({ db: deps.db, notify: deps.notify, log: deps.log, now: core.now, reportRetry: deps.reportRetry, isStopped }, deps.clickup);
  const gitlab = gitlabRoundOf(gitlabDepsOf(deps, core, isStopped));
  // #824: the repositories first, so GitHub's round keeps its timing; each part in its own try, so none stops another. #1055: GitLab's
  // between them, apart from GitHub's backoff and login
  async function runRound(): Promise<void> {
    await repositories();
    try {
      await gitlab(await deps.gitlabRepositories());
    } catch (err) {
      deps.log.error(`read model: the GitLab round failed: ${reasonOf(err)}`);
    }
    try {
      await syncJira(jira, await deps.jiraSources());
    } catch (err) {
      deps.log.error(`read model: the Jira round failed: ${reasonOf(err)}`);
    }
    try {
      await syncClickup(clickup, await deps.clickupSources());
    } catch (err) {
      deps.log.error(`read model: the ClickUp round failed: ${reasonOf(err)}`);
    }
  }
  function runOnce(): Promise<void> {
    // a round still running makes this tick a no-op; GitHub's backoff is the repositories' own check now (#824)
    if (isStopped() || round !== undefined) return Promise.resolve();
    round = runRound().finally(() => {
      round = undefined;
      if (!pending) return;
      pending = false;
      void runOnce(); // after a stop() a no-op: the pending round is dropped
    });
    return round;
  }
  return {
    running: () => round,
    runOnce,
    // #959: a changed selection's round: now, or once the running one, which took the old login's access, settles
    kick: () => {
      if (round === undefined) void runOnce();
      else pending = true;
    },
  };
}

// One read per key in flight, its promise shared; a REFETCH_COOLDOWN_MS cooldown from the key's last start, so reopening a page reads the
// model. blocked: GitHub's REST backoff, which only GitHub's keys take (#1056)
function keyedOf(core: LoopCore, isStopped: () => boolean): {
  once(key: string, again: boolean | undefined, blocked: boolean, read: () => Promise<RefetchOutcome>): Promise<RefetchOutcome>; inFlight(): Promise<RefetchOutcome>[];
} {
  const inFlight = new Map<string, Promise<RefetchOutcome>>();
  const started = new Map<string, number>();
  return {
    inFlight: () => [...inFlight.values()],
    once: (key, again, blocked, read) => {
      const running = inFlight.get(key);
      if (running !== undefined) return running;
      const at = core.now().getTime();
      for (const [other, start] of started) if (at - start >= REFETCH_COOLDOWN_MS) started.delete(other); // pruned on each call: the map holds only the last 10 s
      if (isStopped() || blocked || (started.has(key) && again !== true)) return Promise.resolve('skipped');
      started.set(key, at);
      const promise = read().finally(() => inFlight.delete(key));
      inFlight.set(key, promise);
      return promise;
    },
  };
}

// The issue and PR page refetches (#180, #187) and the GitLab MR page's (#1056), sharing keyedOf's in-flight and cooldown maps
function refetchesOf(deps: ReadModelLoopDeps, core: LoopCore, isStopped: () => boolean): Pick<ReadModelLoop, 'refetch' | 'refetchGitlab'> & { inFlight(): Promise<RefetchOutcome>[] } {
  const keyed = keyedOf(core, isStopped);
  const gitlab = gitlabDepsOf(deps, core, isStopped);
  // A PR's page also needs its poll (#187): pulls/{n}, its reviews and its head's checks, conditional. Its failure is logged and never turns the
  // refetch's own outcome into a failure: the page still answers from the model
  async function polled(access: RefetchDeps, repository: string, number: number): Promise<SyncReport> {
    try {
      return await pollOne({ ...access, isStopped }, repository, number);
    } catch (err) {
      if (err instanceof SyncStopped) return EMPTY_REPORT; // a stop landed after the refetch: no failure, the poll just does not run
      deps.log.error(`read model: the poll of ${repository}#${number} failed: ${reasonOf(err)}`);
      return EMPTY_REPORT;
    }
  }
  async function run(repository: string, number: number): Promise<RefetchOutcome> {
    try {
      const access = await core.access();
      if (access === undefined) return 'skipped';
      const { outcome, kinds, linksError } = await refetchIssue(access, repository, number);
      if (linksError !== undefined) deps.log.warn(`read model: the closing PRs of ${repository}#${number} were not read: ${linksError}`);
      const poll = outcome === 'gone' ? EMPTY_REPORT : await polled(access, repository, number);
      const changed = mergeReports({ kinds, requests: { 200: 0, 304: 0 } }, poll).kinds;
      if (changed.length > 0) deps.notify(repository, changed); // changed or gone, and only what changed
      return poll.kinds.length > 0 ? 'changed' : outcome;
    } catch (err) {
      deps.log.error(`read model: the refetch of ${repository}#${number} failed: ${reasonOf(err)}`);
      return 'failed';
    }
  }
  return {
    inFlight: keyed.inFlight,
    refetch: (repository, number, options = {}) => keyed.once(`${repository}#${number}`, options.again, core.inBackoff(), () => run(repository, number)),
    // the host first: never the key of a GitHub repository's PR, whose path has no host
    refetchGitlab: (host, repository, number, options = {}) =>
      keyed.once(`${host}/${repository}#${number}`, options.again, false, () => refetchGitlabPage(gitlab, host, repository, number)),
  };
}

// The tab's refresh (#282): the option scopes of the view's repositories, now and outside the round, each failure logged on its own. Its promises
// are kept so stop() waits for them: the database closes after it
function optionsRefreshOf(deps: ReadModelLoopDeps, core: LoopCore, isStopped: () => boolean): { refreshOptions: ReadModelLoop['refreshOptions']; inFlight(): Promise<void>[] } {
  const pending = new Set<Promise<void>>();
  const byRepository = new Map<string, Promise<void>>(); // a repository's refresh in flight: the tab's refresh is not throttled
  async function run(repositories: string[]): Promise<void> {
    try {
      const sync = await core.access();
      if (sync === undefined) return;
      for (const repository of repositories) {
        const { report, errors } = await repoScopes({ ...sync, isStopped }, repository, OPTION_SCOPES);
        for (const err of errors) deps.log.error(`read model: the options of ${repository} were not read: ${reasonOf(err)}`);
        if (report.kinds.length > 0) deps.notify(repository, report.kinds);
      }
    } catch (err) {
      if (!(err instanceof SyncStopped)) deps.log.error(`read model: the options refresh failed: ${reasonOf(err)}`);
    }
  }
  return {
    inFlight: () => [...pending],
    refreshOptions: (repositories) => {
      if (isStopped() || core.inBackoff()) return Promise.resolve();
      const running = repositories.flatMap((r) => byRepository.get(r) ?? []);
      const fresh = repositories.filter((r) => !byRepository.has(r));
      if (fresh.length === 0) return Promise.all(running).then(() => undefined);
      const promise = run(fresh).finally(() => {
        pending.delete(promise);
        for (const r of fresh) byRepository.delete(r);
      });
      pending.add(promise);
      for (const r of fresh) byRepository.set(r, promise);
      return Promise.all([...running, promise]).then(() => undefined);
    },
  };
}

/** The daemon's read sync (#180): the network fills the read model in the background, one round every POLL_INTERVAL_MS, apart from the
 * Project poll and its GraphQL backoff; the views learn of a change by the readModel event. */
export function createReadModelLoop(deps: ReadModelLoopDeps): ReadModelLoop {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const isStopped = (): boolean => stopped;
  const core = coreOf(deps);
  const rounds = roundsOf(deps, core, isStopped);
  const refetches = refetchesOf(deps, core, isStopped);
  const options = optionsRefreshOf(deps, core, isStopped);
  return {
    runOnce: rounds.runOnce,
    kick: rounds.kick,
    refetch: refetches.refetch,
    refetchGitlab: refetches.refetchGitlab,
    refreshOptions: options.refreshOptions,
    start: () => {
      void rounds.runOnce();
      timer = setInterval(() => void rounds.runOnce(), POLL_INTERVAL_MS);
    },
    stop: async () => {
      stopped = true;
      if (timer) clearInterval(timer);
      // the database closes after this: never under a transaction a round or a refetch still holds
      await Promise.allSettled([rounds.running(), ...refetches.inFlight(), ...options.inFlight()]);
    },
  };
}
