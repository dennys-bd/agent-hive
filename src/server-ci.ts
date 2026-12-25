import { recordsOf, taskOfActivity } from './activities.js';
import { ciQuery, cleanName, parseCi, parseReviews } from './ci-checks.js';
import { firstLine, GITLAB_LOGS_MAX, headerOf, linesOf, LOG_LINES, type LogBlock, logBlock, moreFailed, unavailable } from './ci-output.js';
import { type GithubFor, groupByMachine } from './github-on.js';
import type { GitlabApi } from './gitlab/api.js';
import { gitlabLogBlocks } from './gitlab/job-logs.js';
import { readMrsCi, retryPipeline } from './gitlab/pipelines.js';
import { readMrReviews } from './gitlab/pr-reviews.js';
import type { MrReads } from './gitlab/pr-states.js';
import type { Logger } from './log.js';
import type { MachineFor } from './machine.js';
import { inBackoff } from './polling.js';
import { openPrUrls, prRepo } from './pull-requests.js';
import { GITHUB_HOST, parsePrLink } from './repo-host.js';
import { OUTPUT_MAX } from './server-stage-commands.js';
import { checksReviews, countedUrls, reviewsReadPassed } from './stage-reviews.js';
import { stageOf, taskId } from './tasks.js';
import type { Activity, CiCheck, CiPrRead, CiRerun, Effect, Gql, HiveEvent, PrReviewsRead, State } from './types.js';

// The server side of a wait stage checking ci (#834, #1183) or reviews (#1184), out of server.ts, which is over 1100 lines: the reads of every waiting task's open PRs, the re-run
// of failed jobs and the fetch of the failed logs, on the host of each PR's link (#790). Every gh call is an argv array with a timeout, so nothing hangs a wait.

export const GH_TIMEOUT_MS = 60_000;
const GH_MAX_BUFFER = 20 * 1024 * 1024;

/** A host's client as a wait reads, re-runs and collects through it, or none when the host has no account. */
export type GitlabWaitAccess = (host: string) => Promise<Pick<GitlabApi, 'graphql' | 'get' | 'post' | 'text'> | undefined>;

export interface CiDeps {
  github: GithubFor; // each PR's gh api graphql, on its machine (#1329)
  gitlab: GitlabWaitAccess; // #1185, #790: each GitLab host's stored account
  machineFor: MachineFor; // the effect's activity's: gh run rerun and gh run view run there (#1329)
  dispatch(event: HiveEvent): Promise<Effect[]>;
  log: Pick<Logger, 'error'>;
  state(): State | undefined;
  now?(): number;
}

export interface CiReader {
  readAll(): Promise<void>;
  readOne(activityId: string): Promise<void>;
  rerun(effect: Extract<Effect, { type: 'ciRerun' }>): Promise<void>;
  collect(effect: Extract<Effect, { type: 'ciCollect' }>): Promise<void>;
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// urls: the task's open PRs, on any host; mrs: the GitLab ones whose reviews the wait counts (#1185)
interface Waiting { activityId: string; urls: string[]; mrs: string[]; hasCi: boolean; hasReviews: boolean }

const isOnGithub = (url: string): boolean => parsePrLink(url)?.host === GITHUB_HOST;

// #1185: none for a wait that checks no reviews, nor from an excepted repository, so a host that holds nothing is never asked and logs no failure
function mrsOf(state: State, activity: Activity, urls: readonly string[]): string[] {
  const stage = activity.wait === undefined || !checksReviews(state, activity) ? undefined : stageOf(state.stages, activity.wait.stage);
  return stage === undefined ? [] : countedUrls(stage, urls).filter((url) => !isOnGithub(url));
}

// Each activity holding a CI read, a wait stage's past its pass too (#1183), or waiting on reviews (#1184), with its task's open PRs; a task
// whose source is in its quota backoff waits for the next tick (its timeout counts)
function waitingIn(state: State, now: number): Waiting[] {
  return state.activities.flatMap((a) => {
    const [hasCi, hasReviews] = [a.ci !== undefined, checksReviews(state, a)];
    const task = hasCi || hasReviews ? taskOfActivity(state, a.id) : undefined;
    if (task === undefined) return [];
    const source = task.item.source;
    if (source !== undefined && inBackoff(Object.hasOwn(state.syncs, source) ? state.syncs[source] : undefined, now)) return [];
    const urls = openPrUrls(recordsOf(state, taskId(task)));
    return [{ activityId: a.id, urls, mrs: mrsOf(state, a, urls), hasCi, hasReviews }];
  });
}

// What one read gave: the CI and the reviews of every PR that could be read; one whose host failed is in neither
interface Reads { ci: CiPrRead[]; reviews: PrReviewsRead[] }

const unique = (urls: readonly string[]): string[] => [...new Set(urls)];

// gh prints each failed line as `<job>\t<step>\t<text>`: the job's own lines, else the run's, the last LOG_LINES
function jobTail(log: string, name: string): string {
  const lines = linesOf(log);
  const own = lines.filter((line) => line.split('\t')[0] === name);
  return (own.length > 0 ? own : lines).slice(-LOG_LINES).join('\n');
}

// Every block keeps its header and the tail of its body inside an even share of OUTPUT_MAX, so the whole fits a later prompt
function capped(blocks: LogBlock[]): string {
  const share = Math.floor(OUTPUT_MAX / Math.max(1, blocks.length)) - 2;
  const text = blocks.map(({ header, body }) => (body === '' ? header : `${header}\n${body.slice(-Math.max(0, share - header.length - 1))}`)).join('\n\n');
  return text.slice(-OUTPUT_MAX);
}

type Gh = (args: string[]) => Promise<string>;

export function createCiReader({ github, gitlab, machineFor, dispatch, log, state, now = Date.now }: CiDeps): CiReader {
  // gh on the machine of an effect's activity (#1329), read before anything is awaited: undefined once the activity is gone
  function ghOf(activityId: string): Gh | undefined {
    const activity = state()?.activities.find((a) => a.id === activityId);
    if (activity === undefined) return undefined;
    const machine = machineFor(activity);
    return async (args) => (await machine.exec('gh', args, { timeout: GH_TIMEOUT_MS, maxBuffer: GH_MAX_BUFFER })).stdout;
  }

  // One query for one machine's PRs. One that fails is logged and its PRs are left out, so their activities get ciClock
  async function askMachine(gql: Gql, urls: string[]): Promise<Reads> {
    try {
      const data = await gql(ciQuery(urls) ?? '');
      return { ci: parseCi(urls, data), reviews: parseReviews(urls, data) };
    } catch (err) {
      log.error(`ci read: ${errorMessage(err)}`);
      return { ci: [], reviews: [] };
    }
  }

  // The GitHub PRs of `urls`, which a GitLab MR never reaches (#1052), one query per machine (#1329), joined before any event is built. No
  // GitHub PR: no query
  async function askGithub(urls: string[]): Promise<Reads> {
    const reads = await Promise.all(groupByMachine(urls, (url) => github(url)).map(([client, group]) => askMachine(client.gql, group)));
    return { ci: reads.flatMap((r) => r.ci), reviews: reads.flatMap((r) => r.reviews) };
  }

  // #1185, #790: one read of each MR through its host's account. One that fails is logged and left out, so its condition stays as it was
  async function askGitlab<T>(what: 'ci' | 'reviews', read: Promise<MrReads<T>>): Promise<T[]> {
    try {
      const { reads, failures } = await read;
      for (const line of failures) log.error(`${what} read gitlab ${line}`);
      return reads;
    } catch (err) {
      log.error(`${what} read gitlab: ${errorMessage(err)}`); // the store unreadable
      return [];
    }
  }

  // Both hosts side by side, in one answer: an event per host would miss the other's PRs, and a task with both would never pass. An MR's CI is
  // asked only for a wait that holds one (#790)
  async function ask(list: Waiting[]): Promise<Reads> {
    const ciMrs = unique(list.flatMap((w) => (w.hasCi ? w.urls.filter((url) => !isOnGithub(url)) : [])));
    const [github, ci, reviews] = await Promise.all([
      askGithub(unique(list.flatMap((w) => w.urls)).filter(isOnGithub)),
      askGitlab('ci', readMrsCi(ciMrs, gitlab)),
      askGitlab('reviews', readMrReviews(unique(list.flatMap((w) => w.mrs)), gitlab)),
    ]);
    return { ci: [...github.ci, ...ci], reviews: [...github.reviews, ...reviews] };
  }

  // The CI's event of one activity: a PR whose read failed, or that the parse left out, reads nothing (never a false pass) and gives ciClock
  // instead, so the timeout still counts. A task with no open PR has nothing to read, so no host's failure holds it
  function ciEvent({ activityId, urls }: Waiting, answer: Reads, at: string): HiveEvent & { activityId: string } {
    const prs = answer.ci.filter((r) => urls.includes(r.url));
    return prs.length === urls.length ? { type: 'ciRead', activityId, at, prs } : { type: 'ciClock', activityId, at };
  }

  // #1184: a dispatch may await the next stage's worktree setup for minutes while the timer reads on. Each read is numbered, and an event of one
  // older than the last its activity got is dropped, so an approval dismissed meanwhile is never applied again
  let reads = 0;
  const latest = new Map<string, number>(); // by activity id
  async function deliver(event: HiveEvent & { activityId: string }, turn: number): Promise<void> {
    if (turn < (latest.get(event.activityId) ?? 0)) return;
    latest.set(event.activityId, turn);
    await dispatch(event);
  }

  // One read for the whole list, then each activity's events, one after the other. #1184: reviews that pass go after the CI and any other before
  // it, so passed never fires on a result the same read contradicts. #1185: the reviews go even with no PR read, which changes nothing unless
  // every open PR is excepted
  async function read(list: Waiting[]): Promise<void> {
    if (list.length === 0) return;
    const turn = ++reads;
    const answer = await ask(list);
    const at = new Date(now()).toISOString();
    for (const waiting of list) {
      const ci = waiting.hasCi ? [ciEvent(waiting, answer, at)] : [];
      const prs = answer.reviews.filter((r) => waiting.urls.includes(r.url));
      const reviews = waiting.hasReviews ? { type: 'reviewsRead' as const, activityId: waiting.activityId, prs } : undefined;
      const current = state();
      const isLast = reviews !== undefined && current !== undefined && reviewsReadPassed(current, reviews);
      const own = reviews === undefined ? [] : [reviews];
      for (const event of isLast ? [...ci, ...own] : [...own, ...ci]) await deliver(event, turn);
    }
  }

  const readAll = async (): Promise<void> => {
    const current = state();
    if (current) await read(waitingIn(current, now()));
  };
  const readOne = async (activityId: string): Promise<void> => {
    const current = state();
    if (current) await read(waitingIn(current, now()).filter((w) => w.activityId === activityId));
  };

  // A GitLab host's client for a re-run or a log; a host with no account is that run's or that block's failure (#790)
  async function clientOf(host: string): Promise<NonNullable<Awaited<ReturnType<GitlabWaitAccess>>>> {
    const api = await gitlab(host);
    if (api === undefined) throw new Error(`${host}: no account`);
    return api;
  }

  async function rerunOne({ host, repo, runId }: CiRerun, gh: Gh): Promise<void> {
    if (host === GITHUB_HOST) await gh(['run', 'rerun', String(runId), '--failed', '-R', repo]);
    else await retryPipeline(await clientOf(host), repo, runId);
  }

  // Each run once; a failure is logged and, past the re-run's grace, the next read sees the checks still failed on a head already re-run, so the stage fails
  async function rerun({ activityId, runs }: Extract<Effect, { type: 'ciRerun' }>): Promise<void> {
    const gh = ghOf(activityId);
    if (gh === undefined) return log.error(`ci rerun: activity ${activityId} is gone`);
    for (const run of runs) await rerunOne(run, gh).catch((err: unknown) => log.error(`ci rerun ${run.runId}: ${firstLine(err)}`));
  }

  // A GitLab check's blocks (#790): a failed child pipeline has one per failed job
  async function gitlabBlocks(check: CiCheck): Promise<LogBlock[]> {
    try {
      return await gitlabLogBlocks(await clientOf(parsePrLink(check.pr)?.host ?? ''), check);
    } catch (err) {
      return [{ header: headerOf(check), body: unavailable(err) }];
    }
  }

  // On GitHub one gh run view per run, shared by its failed jobs; a check with no Actions run is its header alone
  async function blocksOf(failed: CiCheck[], gh: Gh): Promise<LogBlock[]> {
    const logs = new Map<string, Promise<string>>();
    const logOf = (repo: string, runId: number): Promise<string> => {
      const key = `${repo}#${runId}`;
      const known = logs.get(key) ?? gh(['run', 'view', String(runId), '--log-failed', '-R', repo]);
      logs.set(key, known);
      return known;
    };
    const onGitlab = failed.filter((check) => !isOnGithub(check.pr));
    const skipped = new Set(onGitlab.slice(GITLAB_LOGS_MAX)); // #790: each log is a request, and a pipeline may have hundreds
    const blocks = await Promise.all(failed.filter((check) => !skipped.has(check)).map(async (check) => {
      if (!isOnGithub(check.pr)) return gitlabBlocks(check);
      const { runId } = check;
      return [await logBlock(headerOf(check), async () => (runId === undefined ? '' : jobTail(await logOf(prRepo(check.pr), runId), check.name)))];
    }));
    return [...blocks.flat(), ...(skipped.size > 0 ? [moreFailed(skipped.size)] : [])];
  }

  // Always ends in ciFailed, so the stage's collecting mark never outlives the fetch
  async function collect({ activityId, failed }: Extract<Effect, { type: 'ciCollect' }>): Promise<void> {
    const gh = ghOf(activityId);
    let output: string;
    try {
      if (gh === undefined) throw new Error(`activity ${activityId} is gone`);
      output = capped(await blocksOf(failed, gh));
    } catch (err) {
      output = `logs unavailable: ${firstLine(err)}`;
    }
    await dispatch({ type: 'ciFailed', activityId, names: failed.map((c) => cleanName(c.name)), output });
  }

  return { readAll, readOne, rerun, collect };
}
