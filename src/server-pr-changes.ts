// The PR page's changes (#497): what only the host holds of a PR (its diff, its review threads, the compare and the review-request times), read
// beside the fields the model answers and kept in pull_changes per open PR; GitHub's through gh, a GitLab MR's through its host's account (#1058)
import { DIFF_MAX_BYTES, DiffTooLarge, parseDiff, withHash } from './diff.js';
import type { GithubClient, GithubFor } from './github-on.js';
import type { GitlabApi } from './gitlab/api.js';
import { GitlabUnreachable, readMrChanges, revalidateMrChanges } from './gitlab/changes.js';
import type { GitlabAccess } from './gitlab/merge-requests.js';
import { requestTimesOfNotes, threadsOf } from './gitlab/threads.js';
import type { Logger } from './log.js';
import { parseThreads, PR_THREADS_QUERY, prDiffArgs, PrNotFound, requestTimesOf, timelineArgs, withRequestTimes } from './pr-github.js';
import { dropStalePrMarks, type PrReviewStore } from './pr-review-store.js';
import { prLink, prNumber, prRepo } from './pull-requests.js';
import { REFETCH_COOLDOWN_MS, type RefetchOutcome } from './read-model/loop.js';
import { GITHUB_HOST, parsePrLink, type PrLink } from './repo-host.js';
import { type PrPage, type PullChangesRow, sourceLogin } from './read-model/rows.js';
import { prDataOf, type StoredPr } from './read-model/views.js';
import type { RepoRef } from './repos/repositories.js';
import type { Reading, RepoReadModel } from './server-repos.js';
import type { FileDiff, PrChanges } from './types.js';

/** What a read's GitHub half runs on (#1329): the PR's machine's gh, handed with each read. */
export type ChangesClient = Pick<GithubClient, 'gql' | 'gh'>;
/** What the reader keeps (#497); PrRouteDeps carries all of it. gitlab (#1058): a GitLab host's account, which reads an MR's. */
export interface ReaderDeps { gitlab: GitlabAccess; log: Pick<Logger, 'debug' | 'error'>; prReviews: Pick<PrReviewStore, 'read' | 'update'>; notifyPrReview(url: string): void }
/** What one read works with. */
export type ChangesDeps = ReaderDeps & ChangesClient;

/** A head that moved twice while the changes were read (#592): the route's 409. */
export class HeadMoved extends Error {
  constructor() {
    super('the head moved while the PR was read');
    this.name = 'HeadMoved';
  }
}

// #270's cap, checked before a diff is answered or stored. ponytail: gh's own 20 MB buffer answers a larger one with its overflow, a 502
function capped(diff: string): string {
  if (Buffer.byteLength(diff, 'utf8') > DIFF_MAX_BYTES) throw new DiffTooLarge();
  return diff;
}
const filesOf = (diff: string): FileDiff[] => parseDiff(diff).map(withHash);
// An error's class only: its message may carry gh's output, and the log line names the PR by number
const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);
const skipOf = (deps: ChangesDeps, url: string) => (reason: string): void => deps.log.debug(`pr #${prNumber(url)}: an item skipped (${reason})`);

// How far the base moved past the head (#854, #187): REST's compare, for every open PR. A deleted fork has no
// head to compare; a failure is no number
async function behindOf(deps: ChangesDeps, url: string, data: StoredPr): Promise<{ behindBy?: number }> {
  if (data.state !== 'open' || data.headOwner === '') return {};
  try {
    const compare = JSON.parse(await deps.gh(['api', `repos/${prRepo(url)}/compare/${encodeURIComponent(data.baseRef)}...${encodeURIComponent(data.headOwner)}:${encodeURIComponent(data.headRef)}`])) as { behind_by?: unknown };
    return typeof compare.behind_by === 'number' ? { behindBy: compare.behind_by } : {};
  } catch (err) {
    deps.log.debug(`pr #${prNumber(url)}: the compare was not read (${errorName(err)})`);
    return {};
  }
}

// The review-request times (#67, #187): the timeline, read only when a request is pending; a failure only drops the times
async function timesOf(deps: ChangesDeps, url: string, data: StoredPr): Promise<PullChangesRow['requestTimes']> {
  if (data.reviewRequests.length === 0) return [];
  try {
    return requestTimesOf(await deps.gh(timelineArgs(prRepo(url), Number(prNumber(url)))));
  } catch (err) {
    deps.log.debug(`pr #${prNumber(url)}: the timeline was not read (${errorName(err)})`);
    return [];
  }
}

// The marks whose file changed or left the diff go once the answer is out (#592), broadcast only when some went; a fixed log line, since a
// JSON error of the file quotes its content
export async function dropStale(deps: ReaderDeps, url: string, files: FileDiff[]): Promise<void> {
  try {
    const current = await deps.prReviews.read(url);
    if (dropStalePrMarks(current, files) === current) return;
    await deps.prReviews.update(url, (file) => dropStalePrMarks(file, files));
    deps.notifyPrReview(url);
  } catch (err) {
    deps.log.error(`pr review #${prNumber(url)}: the stale marks could not be dropped (${err instanceof Error ? err.name : 'error'})`);
  }
}

// The diff, then the threads with the head they were read at: a push between the two moves the threads' head, which the head guard catches;
// the other order could store a newer diff under older threads
async function diffAndThreads(deps: ChangesDeps, url: string): Promise<[string, unknown]> {
  const diff = await deps.gh(prDiffArgs(url));
  return [diff, await deps.gql(PR_THREADS_QUERY, { url })];
}

/** A full read's row, and the head its threads were read at: the head guard compares both with the model's (#1058). */
interface FullRead { row: PullChangesRow; threadsHead: string }

// GitHub's four reads (#497): the diff then the threads, in parallel with the compare and the times. The diff carries no head: the threads' is the row's
async function readGithub(deps: ChangesDeps, url: string, stored: StoredPr): Promise<FullRead> {
  const [[diff, threads], behind, requestTimes] = await Promise.all([diffAndThreads(deps, url), behindOf(deps, url, stored), timesOf(deps, url, stored)]);
  const read = parseThreads(threads, skipOf(deps, url));
  return { row: { head: read.head, diff: capped(diff), threads: read.threads, truncated: read.truncated, ...behind, requestTimes }, threadsHead: read.head };
}

// The host's account (#1058); none, or a credential store that could not be read, reaches no GitLab
async function gitlabApiOf(deps: ChangesDeps, host: string): Promise<Pick<GitlabApi, 'get'>> {
  const api = await deps.gitlab(host).catch(() => undefined);
  if (api === undefined) throw new GitlabUnreachable();
  return api;
}

// An MR's threads and request times off one discussions listing (#1058); the times only while a request is pending, as GitHub's timeline
function mrDetails(deps: ChangesDeps, url: string, stored: Pick<StoredPr, 'reviewRequests'>, discussions: unknown[], head: string): Pick<PullChangesRow, 'threads' | 'truncated' | 'requestTimes'> {
  const { threads, truncated } = threadsOf(discussions, head, skipOf(deps, url));
  return { threads, truncated, requestTimes: stored.reviewRequests.length === 0 ? [] : requestTimesOfNotes(discussions) };
}
const behindOfMr = (behindBy: number | undefined): { behindBy?: number } => (behindBy === undefined ? {} : { behindBy });

// An MR's full read (#1058): its newest version is the row's head and diff; the MR's own head is the threads', for the head guard
async function readGitlab(deps: ChangesDeps, link: PrLink, url: string, stored: StoredPr): Promise<FullRead> {
  const read = await readMrChanges(await gitlabApiOf(deps, link.host), link.repository, link.number);
  const row = { head: read.head, diff: capped(read.diff), ...mrDetails(deps, url, stored, read.discussions, read.head), ...behindOfMr(read.behindBy) };
  return { row, threadsHead: read.threadsHead };
}

/** A PR the model lacks while the refetch could not reach GitHub (#497): the route's 503, not a 404 for a PR that may exist. */
export class GitHubUnreachable extends Error {
  constructor() {
    super('could not reach GitHub');
    this.name = 'GitHubUnreachable';
  }
}

// A link a route checked or the preload built: always one parsePrLink reads (#1058), a GitHub PR or a GitLab MR
function linkOf(url: string): PrLink {
  const link = parsePrLink(url);
  if (link === undefined) throw new PrNotFound();
  return link;
}
const onGithub = (link: PrLink): boolean => link.host === GITHUB_HOST;

// The refetch of the link's host (#1058): GitHub's, or the MR page's under its GitLab host's account
const refetchOf = (reading: Reading, link: PrLink, options: { again?: boolean } = {}): Promise<RefetchOutcome> =>
  (onGithub(link) ? reading.model.refetch(link.repository, link.number, options) : reading.model.refetchGitlab(link.host, link.repository, link.number, options));

// The PR's page. One the model lacks waits for the refetch, the same promise the fields' read awaits; none after it is PrNotFound, or the
// host's unreachable error when the refetch did not read it (as prFields)
async function pageOf(reading: Reading, link: PrLink): Promise<PrPage> {
  const { repository, number } = link;
  const page = reading.model.db.prPage(reading.source, repository, number);
  if (page !== undefined) return page;
  const outcome = await refetchOf(reading, link);
  const late = outcome === 'gone' ? undefined : reading.model.db.prPage(reading.source, repository, number);
  if (late !== undefined) return late;
  if (outcome !== 'failed' && outcome !== 'skipped') throw new PrNotFound();
  throw onGithub(link) ? new GitHubUnreachable() : new GitlabUnreachable();
}

/** No row at the model's head (#497): the full read. A row head other than the model's, or than the threads' (#1058: an MR's version and the
 * MR read apart), is refetched and read once more, and a second move is HeadMoved. The exception is a refetch that did not read the host: then
 * the answer is at the read's own head (#187). */
export async function readFresh(deps: ChangesDeps, reading: Reading, url: string): Promise<{ stored: StoredPr; row: PullChangesRow }> {
  const link = linkOf(url);
  for (const again of [false, true]) {
    const outcome = again ? await refetchOf(reading, link, { again }) : undefined;
    const page = await pageOf(reading, link);
    const stored = prDataOf(page, sourceLogin(reading.source), link.host);
    const { row, threadsHead } = onGithub(link) ? await readGithub(deps, url, stored) : await readGitlab(deps, link, url, stored);
    const head = page.pull?.headSha ?? row.head; // never polled: the read's own head is all there is
    const refetched = outcome !== 'failed' && outcome !== 'skipped';
    if ((row.head !== head || row.head !== threadsHead) && (!again || refetched)) continue;
    return { stored, row };
  }
  throw new HeadMoved();
}

/** A row as the route answers it (#497): the diff parsed with its hashes, the model's pending requests with the times the row read. */
export function changesOf(stored: Pick<StoredPr, 'reviewRequests'>, row: PullChangesRow): PrChanges {
  return {
    head: row.head, files: filesOf(row.diff), threads: row.threads, truncated: row.truncated,
    ...(row.behindBy === undefined ? {} : { behindBy: row.behindBy }), reviewRequests: withRequestTimes(stored.reviewRequests, row.requestTimes),
  };
}

export interface ChangesReader {
  read(reading: Reading, url: string, fresh: boolean, client: ChangesClient): Promise<{ changes: PrChanges; isLatest(): boolean }>;
  preload(reading: Reading, url: string, client: ChangesClient): Promise<void>; // #497: the full read, stored; the route's own read when one is in flight
}

/** What the preload needs beyond the reader (#497): the model (absent: setup mode or a failed open), the ref of a repository the Hive lists,
 * whose workspace's machine reads a PR no record holds yet (#1329), and the log. */
export interface PreloadDeps { readModel?: RepoReadModel; listed(repository: string): Promise<RepoRef | undefined>; github: GithubFor; log: Pick<Logger, 'debug'> }

// A moved head's diff (#497): the model refetched first, so the next fields read names the head the diff was read at
async function movedDiff(deps: ChangesDeps, reading: Reading, url: string): Promise<string> {
  await reading.model.refetch(prRepo(url), Number(prNumber(url)), { again: true });
  return capped(await deps.gh(prDiffArgs(url)));
}

// GitHub's revalidated row (#497): the threads, the compare and the times in parallel, since threads change without the head moving. The diff
// is read only when the threads' head left the row's, as the diff carries no oid
async function githubRevalidated(deps: ChangesDeps, reading: Reading, url: string, stored: StoredPr, kept: PullChangesRow): Promise<PullChangesRow> {
  const [threads, behind, requestTimes] = await Promise.all([deps.gql(PR_THREADS_QUERY, { url }), behindOf(deps, url, stored), timesOf(deps, url, stored)]);
  const read = parseThreads(threads, skipOf(deps, url));
  const diff = read.head === kept.head ? kept.diff : await movedDiff(deps, reading, url);
  return { head: read.head, diff, threads: read.threads, truncated: read.truncated, ...behind, requestTimes };
}

// An MR's revalidated row (#1058): the discussions and the MR; a head that left the row's reads the newest version, and the model is refetched
// after it, so the next fields read names a head at least as new as the diff's
async function gitlabRevalidated(deps: ChangesDeps, reading: Reading, link: PrLink, url: string, stored: StoredPr, kept: PullChangesRow): Promise<PullChangesRow> {
  const read = await revalidateMrChanges(await gitlabApiOf(deps, link.host), link.repository, link.number, kept.head);
  if (read.version !== undefined) await refetchOf(reading, link, { again: true });
  const head = read.version?.head ?? kept.head;
  const diff = read.version === undefined ? kept.diff : capped(read.version.diff);
  return { head, diff, ...mrDetails(deps, url, stored, read.discussions, head), ...behindOfMr(read.behindBy) };
}

// The revalidation (#497, #1058): the host's row. A changed row sends the pullChanges event, and a new diff drops the stale marks unless a read
// began since. A failure is a debug line by number and leaves the row
async function revalidate(deps: ChangesDeps, reading: Reading, url: string, latestOf: (url: string) => number): Promise<void> {
  const seen = latestOf(url);
  try {
    const link = linkOf(url);
    const page = reading.model.db.prPage(reading.source, link.repository, link.number);
    const kept = reading.model.db.prChanges(reading.source, link.repository, link.number);
    if (page === undefined || kept === undefined) return; // closed or gone since the answer
    const stored = prDataOf(page, sourceLogin(reading.source), link.host);
    const row = onGithub(link) ? await githubRevalidated(deps, reading, url, stored, kept) : await gitlabRevalidated(deps, reading, link, url, stored, kept);
    if (!reading.model.db.setPrChanges(reading.source, link.repository, link.number, row)) return;
    reading.model.notify(link.repository, ['pullChanges']);
    if (row.diff !== kept.diff && latestOf(url) === seen) await dropStale(deps, url, filesOf(row.diff));
  } catch (err) {
    deps.log.debug(`pr #${prNumber(url)}: the changes were not revalidated (${errorName(err)})`);
  }
}

interface Revalidations { start(deps: ChangesDeps, reading: Reading, url: string, fresh: boolean): Promise<void>; stamp(url: string): void }

// One revalidation per PR in flight, its promise shared, and REFETCH_COOLDOWN_MS from its last start, as the refetch's: reopening a page within
// it makes no GitHub call. fresh goes past the cooldown, as the refetch's `again`; with one in flight it chains one more run after it (the
// running one may have read the threads before the write), shared by every fresh read that arrives meanwhile
function revalidationsOf(now: () => number, latestOf: (url: string) => number): Revalidations {
  const inFlight = new Map<string, Promise<void>>();
  const rerun = new Map<string, Promise<void>>();
  const started = new Map<string, number>();
  const stamp = (url: string): void => {
    const at = now();
    for (const [other, start] of started) if (at - start >= REFETCH_COOLDOWN_MS) started.delete(other); // pruned on each call: only the last 10 s
    started.set(url, at);
  };
  const run = (deps: ChangesDeps, reading: Reading, url: string): Promise<void> => {
    const promise = revalidate(deps, reading, url, latestOf).finally(() => { if (inFlight.get(url) === promise) inFlight.delete(url); });
    inFlight.set(url, promise);
    return promise;
  };
  const chain = (deps: ChangesDeps, reading: Reading, url: string, after: Promise<void>): Promise<void> => {
    const next = after.then(() => {
      rerun.delete(url);
      stamp(url);
      return run(deps, reading, url);
    });
    rerun.set(url, next);
    return next;
  };
  return {
    stamp,
    start: (deps, reading, url, fresh) => {
      const running = inFlight.get(url);
      if (running !== undefined && !fresh) return running;
      if (running !== undefined) return rerun.get(url) ?? chain(deps, reading, url, running);
      const last = started.get(url);
      if (!fresh && last !== undefined && now() - last < REFETCH_COOLDOWN_MS) return Promise.resolve();
      stamp(url);
      return run(deps, reading, url);
    },
  };
}

/** GET …/pulls/:number/changes' reads (#497): a row at the model's head answers at once and is revalidated behind the answer; otherwise the full
 * read, stored when the PR is open. Only the latest read of a PR drops marks. ponytail: one entry per link, never pruned */
export function changesReaderOf(deps: ReaderDeps, now: () => number = Date.now): ChangesReader {
  const latest = new Map<string, number>();
  const latestOf = (url: string): number => latest.get(url) ?? 0;
  const revalidations = revalidationsOf(now, latestOf);
  // One full read per PR in flight, shared by the route and hive_pr's preload (#497), so the two never read GitHub twice for one head
  const fulls = new Map<string, Promise<{ stored: StoredPr; row: PullChangesRow }>>();
  const fullRead = (on: ChangesDeps, reading: Reading, url: string): Promise<{ stored: StoredPr; row: PullChangesRow }> => {
    const running = fulls.get(url);
    if (running !== undefined) return running;
    revalidations.stamp(url); // a full read counts as the PR's last read for the cooldown
    const promise = readFresh(on, reading, url).then((read) => {
      const { repository, number } = linkOf(url);
      reading.model.db.setPrChanges(reading.source, repository, number, read.row); // the table takes only an open PR's
      return read;
    }).finally(() => fulls.delete(url));
    fulls.set(url, promise);
    return promise;
  };
  return {
    preload: async (reading, url, { gql, gh }) => { await fullRead({ ...deps, gql, gh }, reading, url); },
    read: async (reading, url, fresh, { gql, gh }) => {
      const on: ChangesDeps = { ...deps, gql, gh };
      const mine = latestOf(url) + 1;
      latest.set(url, mine);
      const isLatest = (): boolean => latestOf(url) === mine;
      const link = linkOf(url);
      const page = await pageOf(reading, link);
      const kept = reading.model.db.prChanges(reading.source, link.repository, link.number);
      if (kept !== undefined && kept.head === page.pull?.headSha) {
        void revalidations.start(on, reading, url, fresh); // never rejects: revalidate logs its own failure
        return { changes: changesOf(prDataOf(page, sourceLogin(reading.source), link.host), kept), isLatest };
      }
      const { stored, row } = await fullRead(on, reading, url);
      return { changes: changesOf(stored, row), isLatest };
    },
  };
}

/** hive_pr's preload (#497): once per PR, its refetch, then the changes' full read, stored, so a task's PR opens fast the first time. Later heads
 * are read when the page opens. No model, an unlisted repository, no login or a failed read is a debug line by number, and nothing is stored.
 * ponytail: the once-set lives in memory, one entry per PR reported since the start */
export function preloaderOf(deps: PreloadDeps, reader: ChangesReader): (url: string) => Promise<void> {
  const preloaded = new Set<string>();
  return async (reported) => {
    const repository = prRepo(reported);
    const number = Number(prNumber(reported));
    const url = prLink(repository, number); // the route's own key, so the two share their full read
    if (preloaded.has(url)) return;
    preloaded.add(url);
    const skip = (why: string): void => deps.log.debug(`pr #${number}: the changes were not preloaded (${why})`);
    try {
      const model = deps.readModel;
      if (model === undefined) return skip('no read model');
      const ref = await deps.listed(repository);
      if (ref === undefined) return skip('its repository is not listed');
      const source = await model.source({ host: GITHUB_HOST }); // hive_pr's preload takes GitHub links only (#1045)
      if (source === undefined) return skip('no GitHub login');
      await model.refetch(repository, number);
      await reader.preload({ model, source }, url, deps.github(url, ref));
    } catch (err) {
      skip(errorName(err));
    }
  };
}
