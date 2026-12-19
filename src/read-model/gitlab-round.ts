import type { Logger } from '../log.js';
import type { RepoRef } from '../repos/repositories.js';
import { isRateLimited } from '../source-errors.js';
import type { GitlabReadAccess } from './access.js';
import type { ReadModel, ScopeKind, SyncKind } from './db.js';
import { GITLAB_MR_IDS_QUERY, GITLAB_MR_QUERY, mrIdsPageOf, mrPageOf, type MrPage, type MrRows } from './gitlab-normalize.js';
import { endsRound, pollOpenMrs } from './gitlab-pulls.js';
import { isReconcileDue } from './reconcile.js';
import { EMPTY_REPORT, joined, mergeReports, PartialSyncError, SyncStopped, type SyncReport } from './sync.js';

export const MAX_PAGES = 1000; // as listAll's (#1047): 100 000 MRs; past it the endCursor is looping, not listing
const ONE_PAGE: SyncReport = { kinds: [], requests: { 200: 1, 304: 0 } };

/** One GitLab repository's read (#1055): the model, the host, its account's rows and client, the clock, the stop and the log. */
export interface GitlabSync extends GitlabReadAccess { db: ReadModel; host: string; now(): Date; isStopped(): boolean; log: Pick<Logger, 'debug' | 'error'> }

/** What the GitLab part of a round needs (#1055): the loop's model, event, log, clock and stop, and a host's account. */
export interface GitlabRoundDeps {
  db: ReadModel;
  notify(repository: string, kinds: SyncKind[]): void;
  log: Pick<Logger, 'debug' | 'error'>;
  now(): Date;
  isStopped(): boolean;
  access(host: string): Promise<GitlabReadAccess | undefined>; // undefined: the host has no account
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Between pages only: each page is its own transaction, so stopping here loses nothing
function throwIfStopped(sync: GitlabSync): void {
  if (sync.isStopped()) throw new SyncStopped();
}

// A scope stamped now; the issues scope keeps the cursor its pages wrote
function stamp(sync: GitlabSync, repository: string, kind: Extract<ScopeKind, 'issues' | 'repo' | 'reconcile'>): void {
  const cursor = kind === 'issues' ? (sync.db.scope(sync.source, repository, 'issues')?.cursor ?? null) : null;
  sync.db.setScope(sync.source, repository, kind, { cursor, etag: null, syncedAt: sync.now().toISOString() });
}

/** One MR's list rows (#1055): every writer runs, each answering whether it wrote. No short circuit may skip one. Shared with the PR page's
 * refetch (#1056). withPoll false leaves the poll's columns as they are (#790). */
export function storeMr(db: ReadModel, mr: MrRows, withPoll = true): { issue: boolean; pull: boolean } {
  const issue = db.upsertIssue(mr.issue, 'sync');
  const pull = [db.setPullFlags(mr.flags), db.setPullRead(mr.key, mr.read), withPoll && db.setPullPoll(mr.key, mr.poll)].some(Boolean);
  return { issue, pull };
}

// An open MR whose page was read keeps its stored pipeline for the poll to compare with (#790): stored here, its jobs would never look due
const isPolled = (db: ReadModel, mr: MrRows): boolean => mr.issue.state === 'open' && db.pullAt(mr.key.source, mr.key.repository, mr.key.number)?.hasPage === true;

// One page in one transaction: the repos row, each MR's rows, and the issues scope's cursor on the page's last MR, so a failure on a later
// page resumes after this one. The boundary MR is read again next round; its upsert writes nothing. syncedAt waits for the listing's end
function storePage(sync: GitlabSync, repository: string, page: MrPage): SyncKind[] {
  const { db, source } = sync;
  return db.transaction((): SyncKind[] => {
    // the methods are the PR page's read (#1056): a round carries the stored ones forward and never erases them
    const repo = db.setRepo({ ...page.repo, methods: db.repo(source, repository)?.methods ?? [] });
    const stored = page.mrs.map((mr) => storeMr(db, mr, !isPolled(db, mr)));
    if (page.last !== undefined) {
      db.setScope(source, repository, 'issues', { cursor: page.last, etag: null, syncedAt: db.scope(source, repository, 'issues')?.syncedAt ?? null });
    }
    return [
      ...(stored.some((s) => s.issue) ? ['issues' as const] : []), ...(repo ? ['repo' as const] : []), ...(stored.some((s) => s.pull) ? ['pulls' as const] : []),
    ];
  });
}

// Every page updated after the round's own cursor (none on a first round: every MR); GraphQL's after walks that one listing. A failure
// after a stored page carries what it stored
async function readListing(sync: GitlabSync, repository: string, from: string | null): Promise<SyncReport> {
  let report = EMPTY_REPORT;
  let after: string | undefined;
  let count = 0;
  try {
    do {
      if (count === MAX_PAGES) throw new Error(`read model: more than ${MAX_PAGES} pages of merge requests in ${repository}`);
      throwIfStopped(sync);
      const answer = await sync.api.graphql(GITLAB_MR_QUERY, { fullPath: repository, updatedAfter: from, after: after ?? null });
      const page = mrPageOf(sync.host, sync.source, repository, answer.body);
      for (const iid of page.skipped) sync.log.debug(`read model: ${sync.host}/${repository}!${iid} is skipped: a merge request state the Hive does not know`);
      report = mergeReports(report, { ...ONE_PAGE, kinds: storePage(sync, repository, page) });
      after = page.next;
      count += 1;
    } while (after !== undefined);
  } catch (err) {
    throw report.kinds.length > 0 ? new PartialSyncError(err, report) : err;
  }
  return report;
}

// Every MR id the project still has. The stop is checked before each page: a listing cut short would look like a project that lost its MRs
async function listedIds(sync: GitlabSync, repository: string): Promise<Set<string>> {
  const ids = new Set<string>();
  let after: string | undefined;
  let count = 0;
  do {
    if (count === MAX_PAGES) throw new Error(`read model: more than ${MAX_PAGES} pages of merge request ids in ${repository}`);
    throwIfStopped(sync);
    const page = mrIdsPageOf(repository, (await sync.api.graphql(GITLAB_MR_IDS_QUERY, { fullPath: repository, after: after ?? null })).body);
    for (const id of page.ids) ids.add(id);
    after = page.next;
    count += 1;
  } while (after !== undefined);
  return ids;
}

// The spaced id listing: updatedAfter never reports a deleted MR. Nothing is deleted before the whole listing is in; the source holds only
// MRs until #792, so every issues row the listing lacks goes, its pulls row with it
async function reconcileMrs(sync: GitlabSync, repository: string): Promise<SyncReport> {
  const kept = await listedIds(sync, repository);
  const { db, source } = sync;
  const gone = db.transaction(() => {
    const ids = db.nodeIds(source, repository, 'issues').filter((id) => !kept.has(id));
    for (const id of ids) db.removeIssue(source, id);
    return ids.length;
  });
  stamp(sync, repository, 'reconcile');
  return { ...EMPTY_REPORT, kinds: gone > 0 ? ['issues'] : [] };
}

/** One GitLab repository's round (#1055): the listing from the issues scope's cursor, the issues and repo scopes stamped, then the poll of
 * the open MRs (#790) and the id listing when due (RECONCILE_EVERY_MS), which an MR the poll could not read does not hold back. A first round
 * read every MR, so it counts as both, as GitHub's listing does (#180). What it stored; a failure after something was stored is a
 * PartialSyncError carrying it; a stop is SyncStopped. */
export async function syncGitlabRepository(sync: GitlabSync, repository: string): Promise<SyncReport> {
  const from = sync.db.scope(sync.source, repository, 'issues')?.cursor ?? null;
  const report = await readListing(sync, repository, from);
  stamp(sync, repository, 'issues');
  stamp(sync, repository, 'repo');
  if (from === null) {
    stamp(sync, repository, 'reconcile');
    return report;
  }
  const polled = await pollOpenMrs(sync, repository);
  let stored = mergeReports(report, polled.report);
  const errors = [...polled.errors];
  if (!errors.some(endsRound) && isReconcileDue(sync.db.scope(sync.source, repository, 'reconcile')?.syncedAt, sync.now())) {
    try {
      stored = mergeReports(stored, await reconcileMrs(sync, repository));
    } catch (err) {
      errors.push(err);
    }
  }
  if (errors.length === 0) return stored;
  const error = errors.find(endsRound) ?? joined(errors); // a stop or a rate limit is the caller's to know, never one of several
  throw stored.kinds.length > 0 ? new PartialSyncError(error, stored) : error;
}

type Next = 'next' | 'host' | 'stop';

// One repository in its own try: what it stored is named even when it failed after; a stop ends the round, a rate limit the host's
async function runRepository(deps: GitlabRoundDeps, sync: GitlabSync, repository: string): Promise<Next> {
  const named = (report: SyncReport): void => {
    deps.log.debug(`read model: ${sync.host}/${repository} 200=${report.requests[200]} kinds=${report.kinds.join(',') || '-'}`);
    if (report.kinds.length > 0) deps.notify(repository, report.kinds);
  };
  try {
    named(await syncGitlabRepository(sync, repository));
    return 'next';
  } catch (caught) {
    if (caught instanceof PartialSyncError) named(caught.report);
    const err = caught instanceof PartialSyncError ? caught.original : caught;
    if (err instanceof SyncStopped) return 'stop';
    if (isRateLimited(err)) {
      deps.log.debug(`read model: the GitLab round of ${sync.host} waits for its rate limit until ${err.retryAt}`);
      return 'host';
    }
    deps.log.error(`read model: the GitLab round of ${sync.host}/${repository} failed: ${reasonOf(err)}`);
    return 'next';
  }
}

// The refs' repositories by host, in first-seen order: a Map keeps a key's first place when it is set again
const byHost = (refs: readonly RepoRef[]): Map<string, string[]> =>
  refs.reduce((hosts, ref) => new Map(hosts).set(ref.host, [...(hosts.get(ref.host) ?? []), ref.repository]), new Map<string, string[]>());

/** The GitLab part of a round (#1055): per host, its stored account, then each of its repositories in its own try. A host with no account
 * makes no call and is logged at debug once until it has one; an access lookup that throws is that host's error alone. A stop is checked
 * before each host and each page. */
export function gitlabRoundOf(deps: GitlabRoundDeps): (refs: readonly RepoRef[]) => Promise<void> {
  const unconnected = new Set<string>(); // a round every 30 s would repeat the line
  async function hostRound(host: string, repositories: string[]): Promise<Next> {
    let access: GitlabReadAccess | undefined;
    try {
      access = await deps.access(host);
    } catch (err) {
      deps.log.error(`read model: the GitLab round of ${host} failed: ${reasonOf(err)}`);
      return 'next';
    }
    if (access === undefined) {
      if (!unconnected.has(host)) deps.log.debug(`read model: the GitLab repositories of ${host} are not read: no GitLab account for ${host}`);
      unconnected.add(host);
      return 'next';
    }
    unconnected.delete(host);
    const sync: GitlabSync = { ...access, host, db: deps.db, now: deps.now, isStopped: deps.isStopped, log: deps.log };
    for (const repository of repositories) {
      const next = await runRepository(deps, sync, repository);
      if (next !== 'next') return next;
    }
    return 'next';
  }
  return async (refs) => {
    for (const [host, repositories] of byHost(refs)) {
      if (deps.isStopped() || (await hostRound(host, repositories)) === 'stop') return;
    }
  };
}
