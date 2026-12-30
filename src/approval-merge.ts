import { activityOf, prsOf, taskOfActivity } from './activities.js';
import { approvalEnd } from './approval-end.js';
import type { Logger } from './log.js';
import { type MergeAsk, type MergeOutcome, type MergePress, type MergeRead, mergeStep } from './merge-step.js';
import { approvalMerges, approvalPrs, isApprovalMerging, MERGING_MESSAGE, pendingConditions } from './on-approve.js';
import { MERGE_METHODS, PrNotFound } from './pr-github.js';
import { prNumber, prRepo } from './pull-requests.js';
import { GITHUB_HOST, parsePrLink } from './repo-host.js';
import { boundTo, githubFailure, type MergeHostDeps } from './server-pr.js';
import { githubShown, mergeOnGithub, readGithubMerge } from './server-pr-github.js';
import { gitlabShown, mergeOnGitlab, readGitlabMerge } from './server-pr-gitlab.js';
import type { Refusal } from './server-tasks.js';
import { stageOf, taskId } from './tasks.js';
import type { Activity, ApprovalMerge, ApprovalMergePr, Config, HiveEvent, MergeMethod, MergeRefusal, State, Task } from './types.js';

// The end of an approval the server starts (#1240): the task's open PRs merged in order when its stage asks for it, then the stage's end. The
// progress is State's (approval.merge), so a run goes on from it after a restart; nothing here outlives a tick.

const HTTP_CONFLICT = 409;

/** A PR's host as an approval reads and merges through it, by the PR's link. */
export interface MergeHosts {
  read(url: string): Promise<MergeRead>;
  shown(url: string): Promise<Pick<MergeRead, 'head' | 'methods'>>;
  merge(url: string, ask: MergeAsk): Promise<MergeOutcome>;
}

export interface ApprovalMergerDeps {
  hosts: MergeHosts;
  state(): State | undefined;
  config(): Pick<Config, 'comb'> | undefined;
  dispatch(event: HiveEvent): Promise<unknown>;
  log: Pick<Logger, 'error' | 'warn' | 'info'>;
}

export interface ApprovalMerger {
  /** Ends the approval the activity awaits: the merge first, when its stage merges and a PR is open. It answers once the merge has started, or why
   * it could not: a PR whose commit the press does not name among them. */
  finish(activityId: string, press?: MergePress): Promise<Refusal | undefined>;
  /** Every running merge, one step on: the server's tick. */
  readAll(): Promise<void>;
  /** The PRs an approval would merge, in order, each with its commit and the methods its repository allows; neither for one that could not be read. */
  rows(task: Task): Promise<{ url: string; methods: readonly MergeMethod[]; head?: string }[]>;
}

const NOTHING_SHOWN: MergePress = { methods: {}, heads: {} };

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Each PR's host by its link: GitHub's through gh on the PR's machine (#1329), a GitLab one's through its account. */
export function mergeHosts(deps: MergeHostDeps): MergeHosts {
  const linkOf = (url: string): NonNullable<ReturnType<typeof parsePrLink>> => {
    const link = parsePrLink(url);
    if (link === undefined) throw new Error('not a pull request link');
    return link;
  };
  const on = <T>(url: string, github: () => Promise<T>, gitlab: (link: ReturnType<typeof linkOf>) => Promise<T>): Promise<T> => {
    const link = linkOf(url);
    return link.host === GITHUB_HOST ? github() : gitlab(link);
  };
  return {
    read: (url) => on(url, () => readGithubMerge(deps.github(url), url), (link) => readGitlabMerge(deps, link, url)),
    shown: (url) => on(url, () => githubShown(deps.github(url), url), (link) => gitlabShown(deps, link)),
    merge: (url, ask) => on(url, () => mergeOnGithub(boundTo(deps, url), url, ask), (link) => mergeOnGitlab(deps, link, url, ask)),
  };
}

// The merge as it is now: the activity still awaits the approval that started it, and nothing stopped it
interface Running { activity: Activity; since: string; merge: ApprovalMerge }
function runningIn(state: State | undefined, activityId: string, since?: string): Running | undefined {
  const activity = state?.activities.find((a) => a.id === activityId);
  const approval = activity?.approval;
  if (activity === undefined || approval?.merge?.state !== 'running' || (since !== undefined && approval.since !== since)) return undefined;
  return { activity, since: approval.since, merge: approval.merge };
}

const queued = (url: string, read: MergeRead, asked: MergeMethod | undefined): ApprovalMergePr => {
  const method = asked !== undefined && read.methods.includes(asked) ? asked : MERGE_METHODS.find((m) => read.methods.includes(m)) ?? 'merge';
  return { url, method, head: read.head, state: 'queued' };
};

export function createApprovalMerger({ hosts, state, config, dispatch, log }: ApprovalMergerDeps): ApprovalMerger {
  const starting = new Set<string>(); // activities whose PRs are being read for a press, so a second one starts nothing
  const advancing = new Set<string>(); // one walk per activity: a tick never joins one under way
  // #1352: hive.log's lines of a merge: the task's shown id and PR numbers, never a title or a link
  const say = (activityId: string, words: string): string => {
    const current = state();
    return `approval merge #${(current && taskOfActivity(current, activityId)?.item.id) ?? '?'}: ${words}`;
  };

  const drop = ({ activity, since }: Running): Promise<unknown> => dispatch({ type: 'approvalMerge', activityId: activity.id, since });

  async function endStage(activityId: string): Promise<void> {
    const [current, settings] = [state(), config()];
    const task = current && taskOfActivity(current, activityId);
    if (!current || !settings || !task) return;
    const ended = runningIn(current, activityId) === undefined ? undefined : say(activityId, 'stage ended'); // worded now: the end may take the task out of State
    for (const event of approvalEnd(current, task, activityId, settings)) await dispatch(event);
    if (state()?.cleanStop !== undefined) return; // a quit takes no transition: the next boot ends it
    const stuck = runningIn(state(), activityId); // the stage lost its way on during the run: the approval is the user's again, and approving says why
    if (stuck === undefined) return ended === undefined ? undefined : log.info(ended);
    log.warn('approval merge: merged, but the stage has no transition to take');
    await drop(stuck);
  }

  // One PR's line, written on the approval that started the run; false once that approval is gone
  async function write({ activity, since, merge }: Running, pr: ApprovalMergePr, patch: Partial<ApprovalMergePr>, run: ApprovalMerge['state'] = 'running'): Promise<boolean> {
    const prs = merge.prs.map((p) => (p.url === pr.url ? { ...p, ...patch } : p));
    await dispatch({ type: 'approvalMerge', activityId: activity.id, since, merge: { state: run, prs } });
    return runningIn(state(), activity.id, since) !== undefined;
  }

  const refuse = async (run: Running, pr: ApprovalMergePr, refusal: MergeRefusal, base?: string): Promise<false> => {
    log.warn(say(run.activity.id, `refused: PR #${prNumber(pr.url)} (${refusal})`));
    await write(run, pr, { state: 'refused', refusal, ...(refusal === 'conflict' && base !== undefined ? { base } : {}) }, 'refused');
    return false;
  };

  const merged = async (run: Running, pr: ApprovalMergePr): Promise<boolean> => {
    log.info(say(run.activity.id, `PR #${prNumber(pr.url)} merged`));
    await dispatch({ type: 'prStates', states: [{ url: pr.url, state: 'merged' }] });
    return write(run, pr, { state: 'merged' });
  };

  // Whether a PR would merge into the branch of one of the task's that already ended there: a stack's next slice, until its host or a person
  // retargets it. The code would never reach the base, and a merged PR cannot be opened again
  async function isOnEndedBranch({ activity }: Running, pr: ApprovalMergePr, base: string | undefined): Promise<boolean> {
    const current = state();
    const task = current && taskOfActivity(current, activity.id);
    if (!task || base === undefined) return false;
    const others = prsOf(current, taskId(task)).filter((p) => p.url !== pr.url && prRepo(p.url) === prRepo(pr.url));
    if (others.every((p) => p.state === 'open')) return false;
    const reads = await Promise.all(others.map((p) => hosts.read(p.url).catch((err: unknown) => {
      if (err instanceof PrNotFound) return undefined; // deleted on its host: no branch to be based on
      throw err;
    })));
    const onBase = reads.filter((read) => read?.branch === base);
    return onBase.length > 0 && onBase.every((read) => read?.state !== 'open'); // an open one on that branch carries the code on
  }

  // What a wait still asks of this PR: a condition taken back while the run is under way, as CI by a push to another of the task's PRs, or a CI pass
  // on the commit being merged, since the one in may be an older commit's until the next read
  const isHeldByWait = ({ activity }: Running, pr: ApprovalMergePr): boolean => {
    const current = state();
    const task = current && taskOfActivity(current, activity.id);
    if (!current || !task) return false;
    const stage = stageOf(current.stages, task.stage);
    const asksCi = stage?.action === 'wait' && stage.conditions?.includes('ci') === true;
    return pendingConditions(current, task).length > 0 || (asksCi && activity.ci?.passedHeads?.includes(pr.head) !== true);
  };

  // The host's merge, then its answer. One that failed is read again, since the host may have merged it all the same; a read that fails too
  // leaves the PR merging, and the next tick reads it before anything is sent
  async function mergeOne(run: Running, pr: ApprovalMergePr): Promise<boolean> {
    const outcome = await hosts.merge(pr.url, { method: pr.method, head: pr.head });
    if (outcome.kind === 'merged' || outcome.kind === 'already') {
      const goesOn = await merged(run, pr);
      if (outcome.kind === 'merged') await outcome.publish();
      return goesOn;
    }
    log.warn(`approval merge pr #${prNumber(pr.url)}: ${outcome.kind === 'refused' ? outcome.refusal.message : errorMessage(outcome.err).replace(/\s+/g, ' ')}`);
    const read = await hosts.read(pr.url);
    if (read.state === 'merged') return merged(run, pr);
    const step = mergeStep(read, pr.head);
    return refuse(run, pr, step === 'merge' || step === 'wait' ? 'other' : step, read.base);
  }

  // One PR one step on; true while the walk goes on to the next step
  async function advanceOne(run: Running, pr: ApprovalMergePr): Promise<boolean> {
    const read = await hosts.read(pr.url);
    const step = mergeStep(read, pr.head);
    const isStale = read.state === 'open' && step === 'merge' && await isOnEndedBranch(run, pr, read.base);
    const now = runningIn(state(), run.activity.id, run.since); // a move, a delete or a feedback while the host answered ends it here
    if (now === undefined) return false;
    if (read.state === 'merged') return merged(now, pr);
    if (read.state === 'closed') {
      await dispatch({ type: 'prStates', states: [{ url: pr.url, state: 'closed' }] });
      const prs = now.merge.prs.filter((p) => p.url !== pr.url);
      if (prs.length === 0) await drop(now); // nothing merged, so nothing is approved: the task awaits again
      else await dispatch({ type: 'approvalMerge', activityId: now.activity.id, since: now.since, merge: { ...now.merge, prs } });
      return prs.length > 0;
    }
    if (isStale && pr.state === 'checks') return refuse(now, pr, 'staleBase');
    // stale: one tick for a host that retargets it by itself when the branch is deleted. The wait holds only what would merge: a refusal is told at once,
    // and a push must be, since no later CI pass is on the commit approved
    if (step === 'wait' || isStale || (step === 'merge' && isHeldByWait(now, pr))) {
      if (pr.state !== 'checks') {
        log.info(say(now.activity.id, `PR #${prNumber(pr.url)} waits for its checks`));
        await write(now, pr, { state: 'checks' });
      }
      return false;
    }
    if (step !== 'merge') return refuse(now, pr, step, read.base);
    return (await write(now, pr, { state: 'merging' })) && mergeOne(now, pr);
  }

  // The run from where State says it is, until it waits, is refused, stops or ends the stage. A read that fails changes nothing
  async function advance(activityId: string): Promise<void> {
    if (advancing.has(activityId)) return;
    advancing.add(activityId);
    try {
      for (let goesOn = true; goesOn; ) {
        const run = runningIn(state(), activityId);
        if (run === undefined) return;
        const next = run.merge.prs.find((pr) => pr.state !== 'merged');
        if (next === undefined) return await endStage(activityId);
        goesOn = await advanceOne(run, next);
      }
    } catch (err) {
      log.error(`approval merge: ${errorMessage(err)}`);
    } finally {
      advancing.delete(activityId);
    }
  }

  // Every PR read before anything is stored: an unreadable one fails the press with the host's error, and so does one whose commit the page did not
  // show, pushed or added to the task since
  async function start(activityId: string, since: string, urls: readonly string[], { methods, heads }: MergePress): Promise<Refusal | undefined> {
    let prs: ApprovalMergePr[];
    try {
      prs = await Promise.all(urls.map(async (url) => queued(url, await hosts.read(url), Object.hasOwn(methods, prRepo(url)) ? methods[prRepo(url)] : undefined)));
    } catch (err) {
      log.warn(`approval merge: ${errorMessage(err).replace(/\s+/g, ' ')}`);
      return githubFailure(err);
    }
    const unseen = prs.find((pr) => heads[pr.url] !== pr.head);
    if (unseen !== undefined) {
      log.warn(say(activityId, `refused: PR #${prNumber(unseen.url)} (unseen)`));
      return { status: HTTP_CONFLICT, message: `o PR #${prNumber(unseen.url)} tem commits que a lista não mostrou` };
    }
    await dispatch({ type: 'approvalMerge', activityId, since, merge: { state: 'running', prs } });
    log.info(say(activityId, `started: PR ${prs.map((pr) => `#${prNumber(pr.url)}`).join(', ')}`));
    void advance(activityId); // never rejects: the press is answered, the run goes on
    return undefined;
  }

  async function finish(activityId: string, press: MergePress = NOTHING_SHOWN): Promise<Refusal | undefined> {
    const current = state();
    const task = current && taskOfActivity(current, activityId);
    const activity = task && activityOf(current, taskId(task));
    if (!task || activity?.approval === undefined) return undefined; // answered meanwhile
    if (isApprovalMerging(activity) || starting.has(activityId)) return { status: HTTP_CONFLICT, message: MERGING_MESSAGE };
    const urls = approvalMerges(current, task) ? approvalPrs(current, task).map((pr) => pr.url) : [];
    if (urls.length === 0) return void (await endStage(activityId));
    if (pendingConditions(current, task).length > 0) return undefined; // a decomposition just written in a wait: its tasks stay and the approval awaits the rest
    starting.add(activityId);
    try {
      return await start(activityId, activity.approval.since, urls, press);
    } finally {
      starting.delete(activityId);
    }
  }

  const readAll = async (): Promise<void> => {
    await Promise.all((state()?.activities ?? []).filter(isApprovalMerging).map((a) => advance(a.id)));
  };

  const rows = (task: Task): ReturnType<ApprovalMerger['rows']> => {
    const current = state();
    const prs = current === undefined ? [] : approvalPrs(current, task);
    return Promise.all(prs.map(async ({ url }) => {
      try {
        const { head, methods } = await hosts.shown(url);
        return { url, methods, head };
      } catch (err) {
        log.warn(`approval merge pr #${prNumber(url)}: ${errorMessage(err).replace(/\s+/g, ' ')}`);
        return { url, methods: [] };
      }
    }));
  };

  return { finish, readAll, rows };
}

/** A decomposition write's answer once everything is written (#1240): a merge that could not start says so by its code, since the tasks exist. */
export const afterWrite = (held: Refusal | undefined): Refusal | undefined => (held === undefined ? undefined : { ...held, code: 'merge' });
