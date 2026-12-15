import { recordsOf, taskOfActivity, withActivity } from './activities.js';
import { type CiVerdict, ciVerdict, cleanName } from './ci-checks.js';
import { isDelivered, mergedOnly, prNumber, prRepo } from './pull-requests.js';
import { withResult } from './record-kit.js';
import { ensureActivity, none, type Reduced, sourceWrites, stoppedWork, withTask } from './reducer-kit.js';
import { freshCi, settle } from './stage-wait.js';
import { onSource, sourceOf, stageOf, taskId } from './tasks.js';
import { timeoutMs } from './timeout.js';
import { advance } from './transit.js';
import { exitOf } from './transitions.js';
import { CI_FAILED, type Activity, type CiCheck, type CiPrRead, type CiRerun, type HiveEvent, type Stage, type StageCi, type StageCiCheck, type State, type Task } from './types.js';

// A stage that waits for the CI of the task's open PRs (#834), beside stage-commands.ts and out of orchestrator.ts, which is over 800 lines.
// Pure: every function returns new objects. The server reads the checks (server-ci.ts) and answers ciRead; the failed logs come back with
// ciFailed. A wait stage checking ci (#1183) runs on the same reads: its ends go to settle (stage-wait.ts), and it reads on after a pass, until
// the wait ends. Known ceiling: a save that removes the stage while a task waits there drops the stopped task with it, as for a commands stage.

const NAMES_SHOWN = 3; // the error names the first failures; the rest count as +n
const RERUN_GRACE_MS = 5 * 60_000; // how long after a re-run's ask an old failure still reads as pending

/** A wait-for-CI stage starts on the task (#834): its onStart list written in order, the wait on the activity, born for it when it has none,
 * its last failure cleared, and a read at once. No worker, no worktree, no signal, no budget: nothing runs here. */
export function startCi(given: State, task: Task): Reduced {
  const stage = stageOf(given.stages, task.stage);
  const born = ensureActivity(given, task);
  if (!born || stage?.action !== 'waitForCi') return none(given); // dueActions and start only pass a task with a workspace
  const written = sourceWrites(task, onSource(stage.onStart, sourceOf(task)));
  const { stopped: _stopped, stoppedAt: _stoppedAt, error: _error, ...unstopped } = born.activity;
  const waiting: Activity = { ...unstopped, ci: freshCi(stage.name, new Date().toISOString()) };
  return { state: withActivity(withTask(born.state, written.task), waiting), effects: [...written.effects, { type: 'ciRead', activityId: waiting.id }] };
}

interface Wait { activity: Activity; ci: StageCi; task: Task }

// The wait `activityId` holds, with its task; undefined during a Quit, for an activity holding none, and once the task left
function waitOf(state: State, activityId: string): Wait | undefined {
  if (state.cleanStop) return undefined;
  const activity = state.activities.find((a) => a.id === activityId);
  const task = activity && taskOfActivity(state, activity.id);
  return activity?.ci && task ? { activity, ci: activity.ci, task } : undefined;
}

const listed = (names: readonly string[]): string => {
  const rest = names.length - NAMES_SHOWN;
  return `${names.slice(0, NAMES_SHOWN).join(', ')}${rest > 0 ? ` +${rest}` : ''}`;
};

// #1183: whether a wait's CI passed already: it reads on until the wait ends, so a pass can be taken back
const hasPassed = ({ activity }: Wait): boolean => activity.wait?.passed.includes('ci') === true;

// #1183: a wait's CI failed: ciFailed fires with the output on the record; with no transition the task stops naming the checks, as below
const failWaitCi = (state: State, activityId: string, output: string, names: readonly string[]): Reduced =>
  settle(state, activityId, 'ci', { trigger: 'ciFailed', cause: names.join(', '), error: `${CI_FAILED}${listed(names)}`, record: { ci: { verdict: 'failed', output } } });

// #1183: a wait's CI passed: the verdict on the record, the last read's count and checks gone so no clock judges them, and the condition in.
// The same state once it is in: a quiet wait reads a pass every 30 s
function passWaitCi(state: State, wait: Wait): Reduced {
  if (hasPassed(wait)) return none(state);
  const { activity, ci, task } = wait;
  const { stage, since, reran, rerunAt, fellBack } = ci;
  const quiet: StageCi = { stage, since, reran, ...(rerunAt === undefined ? {} : { rerunAt }), ...(fellBack === undefined ? {} : { fellBack }) };
  return settle(withResult(withActivity(state, { ...activity, ci: quiet }), task, { ci: { verdict: 'passed' } }), activity.id, 'ci', 'passed');
}

// failed: the verdict and the output on the record, the wait gone, the task stopped in its stage with the failures named, out of the automation
// until a manual start, as a commands stage leaves it; a failed transition takes the task on instead (#134)
function failCi(state: State, { activity, task }: Wait, output: string, names: readonly string[]): Reduced {
  if (activity.wait !== undefined) return failWaitCi(state, activity.id, output, names);
  const { ci: _ci, ...rest } = activity;
  if (exitOf(state, task.stage, 'verdict', 'failed') !== undefined) { // #134: a failed transition takes the task on with the logs on the record
    const failed = withResult(withActivity(state, rest), task, { ci: { verdict: 'failed', output } });
    const { state: advanced, effects } = advance(failed, task, { trigger: 'verdict', verdict: 'failed', cause: names.join(', ') }); // #915: every name, the try's cause
    return { state: advanced, effects };
  }
  const stopped: Activity = { ...rest, stopped: true, stoppedAt: new Date().toISOString(), error: `${CI_FAILED}${listed(names)}` };
  return none(withResult(withActivity(state, stopped), task, { ci: { verdict: 'failed', output } }));
}

// passed: the verdict on the record, the wait gone, the task moved on as a commands stage's pass moves it
function passCi(state: State, wait: Wait): Reduced {
  const { activity, task } = wait;
  if (activity.wait !== undefined) return passWaitCi(state, wait);
  const { ci: _ci, ...rest } = activity;
  const passed = withResult(withActivity(state, rest), task, { ci: { verdict: 'passed' } });
  const { state: advanced, effects } = advance(passed, task, { trigger: 'verdict', verdict: 'passed' }); // #134: passed fires its transition
  return { state: advanced, effects };
}

// #598: each check runs on its own clock, read from GitHub at every read, so a push or a re-run restarts it. A running check is bounded by
// timeout from its start; a queued one by queueTimeout from its suite's creation, or from the wait's start for a required name no check reports
// yet, and never from before the last re-run's ask, since a re-run keeps its suite. A wait with no check to time (awaiting approval, no open PR)
// waits on someone, not on a runner: queueTimeout from the wait's start. An absent key bounds nothing.
const limitOf = (text: string | undefined): number | undefined => (text === undefined ? undefined : timeoutMs(text));
const over = (from: string, limit: number | undefined, at: string): boolean => limit !== undefined && Date.parse(at) - Date.parse(from) > limit;
const latest = (a: string, b: string | undefined): string => (b !== undefined && Date.parse(b) > Date.parse(a) ? b : a);
const queueOver = (stage: Stage, ci: StageCi, at: string): boolean => over(ci.since, limitOf(stage.queueTimeout), at);

// #1183: a wait whose pass was taken back, or whose ci a save added, has a ci.since later than its own start. Its queue counts from there at the
// earliest: a re-run asked on GitHub leaves no rerunAt, and its suite's creation is as old as the first run. Only for overdue; never stored
const fromReopen = ({ wait }: Activity, ci: StageCi): StageCi =>
  (wait === undefined || wait.since === ci.since ? ci : { ...ci, rerunAt: latest(ci.since, ci.rerunAt) });

function overdue(stage: Stage, ci: StageCi, checks: readonly StageCiCheck[], waits: readonly string[], at: string): string[] {
  const [run, queue] = [limitOf(stage.timeout), limitOf(stage.queueTimeout)];
  const queued = `(queued over ${stage.queueTimeout ?? ''})`;
  const timed = checks.flatMap((c) => {
    if (c.state !== 'pending') return [];
    if (c.startedAt !== undefined) return over(c.startedAt, run, at) ? [`${c.name} (ran over ${stage.timeout ?? ''})`] : [];
    return over(latest(c.queuedAt ?? ci.since, ci.rerunAt), queue, at) ? [`${c.name} ${queued}`] : [];
  });
  return [...timed, ...(queueOver(stage, ci, at) ? waits.map((w) => `${w} ${queued}`) : [])];
}

// The output after a timeout, in English as a commands stage's lines are: every check or wait that ran out, with its limit
const timeoutOutput = (names: readonly string[]): string => `CI timed out · ${names.join(', ')}`;

// #1052: a GitLab PR, whose CI is not read until #790: it holds the wait, so a timeout names it
const unreadWait = (url: string): string => `#${prNumber(url)} (GitLab PR's CI is not read yet)`;
// An open PR that reports no check yet is a wait of its own; an unread GitLab PR stands in for it, since it counts no check either
// ponytail: a GitHub PR with no checks beside an unread MR is named by the MR alone; name both if a timeout ever needs to tell them apart
const withUnread = (total: number | undefined, unread: readonly string[]): string[] => [...(total === 0 && unread.length === 0 ? ['no checks'] : []), ...unread];

// #854, #598: the waits with no check to time, as a timeout names them
const waitsOf = (verdict: CiVerdict): string[] => {
  if (verdict.kind === 'awaiting') return verdict.workflows.map((w) => `${cleanName(w)} (awaiting approval)`);
  if (verdict.kind !== 'pending') return [];
  return verdict.waitingPr ? ['no open PR'] : withUnread(verdict.total, (verdict.unread ?? []).map(unreadWait));
};
// The same waits for a tick, from the last read's count and unread PRs; none known before the first read after a boot
const lastWaits = (ci: StageCi): string[] => (ci.waitingPr ? ['no open PR'] : withUnread(ci.total, ci.unread ?? []));

// #914: both lists come from stageChecks in one order, so equal JSON means no check changed state or time
const sameChecks = (a: readonly StageCiCheck[] | undefined, b: readonly StageCiCheck[] | undefined): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

// pending: the card's count and the running block's checks (#914), and the unread GitLab PRs (#1052); the same state when the read changed
// nothing, so a quiet wait writes nothing every 30 s. A running read ends a maintainer's wait and a held failure (#854)
function counted(state: State, activity: Activity, ci: StageCi, verdict: Extract<CiVerdict, { kind: 'pending' }>): Reduced {
  const { waitingPr: _waitingPr, awaiting: _awaiting, noRerun: _noRerun, unread: _unread, ...rest } = ci;
  const unread = (verdict.unread ?? []).map(unreadWait);
  const next: StageCi = {
    ...rest, done: verdict.done, total: verdict.total, checks: verdict.checks, ...(verdict.waitingPr ? { waitingPr: true as const } : {}), ...(unread.length > 0 ? { unread } : {}),
  };
  const was = activity.ci;
  const same = next.done === was?.done && next.total === was?.total && next.waitingPr === was?.waitingPr && next.fellBack === was?.fellBack
    && was?.awaiting === undefined && was?.noRerun === undefined && sameChecks(next.checks, was?.checks) && JSON.stringify(next.unread) === JSON.stringify(was?.unread);
  return none(same ? state : withActivity(state, { ...activity, ci: next }));
}

// #854: workflows await a maintainer's approval: nothing ends, the card counts them; the same state while the count holds
function awaited(state: State, activity: Activity, ci: StageCi, workflows: readonly string[], checks: StageCiCheck[]): Reduced {
  const { noRerun: _noRerun, ...rest } = ci;
  const was = activity.ci;
  const same = was?.awaiting === workflows.length && was.noRerun === undefined && was.fellBack === ci.fellBack && sameChecks(was.checks, checks);
  return none(same ? state : withActivity(state, { ...activity, ci: { ...rest, awaiting: workflows.length, checks } }));
}

// #854: rerunOnce asked for a re-run the login may not ask: the wait holds for a new push or a maintainer's re-run, until queueTimeout from the wait's start (#598)
function withoutRerun(state: State, activity: Activity, ci: StageCi): Reduced {
  const was = activity.ci;
  if (was?.noRerun === true && was.awaiting === undefined && was.fellBack === ci.fellBack && sameChecks(was.checks, ci.checks)) return none(state);
  const { awaiting: _awaiting, ...rest } = ci;
  return none(withActivity(state, { ...activity, ci: { ...rest, noRerun: true } }));
}

const cannotRerun = (failed: readonly CiCheck[], prs: readonly CiPrRead[]): boolean => failed.some((c) => prs.find((p) => p.url === c.pr)?.canPush === false);

interface Read { activity: Activity; ci: StageCi; at: string }

// gh run rerun keeps the run's id and GitHub flips its checks to pending a little later, so a failure on a re-run head that completed by the
// re-run's ask is the old one: pending until it completes again, for RERUN_GRACE_MS at most, so a re-run gh refused still ends the wait.
// Known ceiling: one rerunAt for every head, the last re-run's
function sinceRerun({ reran, rerunAt }: StageCi, prs: readonly CiPrRead[], at: string): CiPrRead[] {
  if (rerunAt === undefined || Date.parse(at) - Date.parse(rerunAt) > RERUN_GRACE_MS) return [...prs];
  const old = (c: CiCheck): boolean => c.state === 'failure' && (c.at === undefined || Date.parse(c.at) <= Date.parse(rerunAt));
  const requeued = ({ startedAt: _startedAt, ...c }: CiCheck): CiCheck => ({ ...c, state: 'pending' }); // #598: the old run's start is not the re-run's: the failure is queued until GitHub reports the new run
  return prs.map((p) => (reran.includes(p.head) ? { ...p, checks: p.checks.map((c) => (old(c) ? requeued(c) : c)) } : p));
}

// failed: a re-run once per head when every failure is an Actions run on a head not re-run yet, each run once; else the logs are fetched and
// the stage ends when they are in
function failedRead(state: State, { activity, ci, at }: Read, stage: Stage, failed: CiCheck[], prs: readonly CiPrRead[]): Reduced {
  const headOf = (check: CiCheck): string => prs.find((p) => p.url === check.pr)?.head ?? '';
  const rerun = stage.rerunOnce === true && failed.every((c) => c.runId !== undefined && !ci.reran.includes(headOf(c)));
  if (!rerun) return { state: withActivity(state, { ...activity, ci: { ...ci, collecting: true } }), effects: [{ type: 'ciCollect', activityId: activity.id, failed }] };
  const runs = [...new Map(failed.flatMap((c): [string, CiRerun][] => (c.runId === undefined ? [] : [[`${prRepo(c.pr)}#${c.runId}`, { repo: prRepo(c.pr), runId: c.runId }]]))).values()];
  const reran = [...new Set([...ci.reran, ...failed.map(headOf)])];
  return { state: withActivity(state, { ...activity, ci: { ...ci, reran, rerunAt: at } }), effects: [{ type: 'ciRerun', activityId: activity.id, runs }] };
}

// #264, #669: what keeps a PR from merging that a push clears, judged on every read before the checks: GitHub runs no checks on a conflicting
// PR, and a behind or unsigned one passes its checks yet cannot merge, so waiting could only reach review unmergeable. Per PR: conflict, behind,
// unsigned, one cause and one line each. cleanName: the base is GitHub's text and reaches the cause and the Dev prompt, so it keeps no control
// character and no line break; the shas passed parseCi's hex check
function blocksOf(p: CiPrRead): { name: string; line: string }[] {
  const base = cleanName(p.base ?? 'the base branch');
  const pr = `PR #${prNumber(p.url)}`;
  const unsigned = p.unsigned ?? [];
  return [
    ...(p.conflicting === true ? [{ name: `conflict with ${base}`, line: `${pr} conflicts with ${base}: update the branch from ${base} and resolve the conflicts, then push.` }] : []),
    ...(p.behind === true ? [{ name: `behind ${base}`, line: `${pr} is behind ${base}, which requires branches to be up to date: update the branch from ${base}, then push.` }] : []),
    ...(unsigned.length > 0
      ? [{ name: 'unsigned commits', line: `${pr} has commits without a verified signature, which ${base} requires: ${unsigned.join(', ')}. Re-sign them and push with --force-with-lease.` }]
      : []),
  ];
}

// Every PR's blocks in read order, as the card's error and the Dev prompt list them; none when no PR is blocked
function blockOf(prs: readonly CiPrRead[]): { names: string[]; output: string } | undefined {
  const found = prs.flatMap(blocksOf);
  return found.length === 0 ? undefined : { names: found.map((b) => b.name), output: found.map((b) => b.line).join('\n') };
}

// With no open PR, whether the delivery leaves CI nothing to decide: every PR merged (#304), or, in a wait, one merged and none open, as its merge
// condition reads it (#1183)
const isPastCi = (state: State, { activity, task }: Wait, prs: readonly CiPrRead[]): boolean =>
  prs.length === 0 && (activity.wait === undefined ? mergedOnly : isDelivered)(recordsOf(state, taskId(task)));

// #1183: a wait's CI passed and this read is no pass (a push, a re-run): pending again before anything else acts, so an approve while the logs are
// in flight fires nothing. Its clock starts over at this read, or a push after a long approval would time out at once; the activity is looked up
// again, or the passed list just taken back would be written over. Any other wait goes on as it is
function reopened(state: State, wait: Wait, ci: StageCi, at: string): { state: State; activity: Activity; ci: StageCi } {
  const { activity } = wait;
  if (!hasPassed(wait)) return { state, activity, ci };
  const pending = settle(state, activity.id, 'ci', 'pending').state;
  const fresh: StageCi = { ...ci, since: at };
  const back: Activity = { ...(pending.activities.find((a) => a.id === activity.id) ?? activity), ci: fresh };
  return { state: withActivity(pending, back), activity: back, ci: fresh };
}

/** One read of the wait's PRs (#834): a merge block first (#264, #669), then a final verdict, then each check's clock for a wait still open (#515, #598). With no open PR, a task whose PRs are all merged passes (#304). A wait fetching its logs, an unknown
 * activity and a Quit ignore it. The first read whose required fell back marks it, so the fact log says so once. A wait whose CI passed (#1183)
 * judges no merge block: the base moving on sends back no work already reviewed. */
export function ciRead(state: State, { activityId, at, prs }: Extract<HiveEvent, { type: 'ciRead' }>): Reduced {
  const wait = waitOf(state, activityId);
  const stage = wait && stageOf(state.stages, wait.ci.stage);
  if (!wait || !stage || wait.ci.collecting) return none(state);
  const block = hasPassed(wait) ? undefined : blockOf(prs); // before the verdict, so a blocked read marks no fellBack; no re-run and no logs: the fix is a push, which restarts CI
  if (block) return failCi(state, wait, block.output, block.names);
  const verdict = ciVerdict(sinceRerun(wait.ci, prs, at), stage);
  const marked: StageCi = verdict.fellBack && !wait.ci.fellBack ? { ...wait.ci, fellBack: true } : wait.ci;
  if (verdict.kind === 'passed' || isPastCi(state, wait, prs)) return passCi(state, { ...wait, ci: marked });
  return unpassed(reopened(state, wait, marked, at), { stage, verdict, prs, at, task: wait.task });
}

/** Whether a read that ended the CI passed it (#1183): ciRead's decision, asked again of the state it decided on, for a task the read took out of
 * the Hive, which keeps no result to tell. */
export function ciReadPassed(state: State, { activityId, at, prs }: Extract<HiveEvent, { type: 'ciRead' }>): boolean {
  const wait = waitOf(state, activityId);
  const stage = wait && stageOf(state.stages, wait.ci.stage);
  if (!wait || !stage || (!hasPassed(wait) && blockOf(prs) !== undefined)) return false;
  return isPastCi(state, wait, prs) || ciVerdict(sinceRerun(wait.ci, prs, at), stage).kind === 'passed';
}

interface Unpassed { stage: Stage; verdict: Exclude<CiVerdict, { kind: 'passed' }>; prs: readonly CiPrRead[]; at: string; task: Task }

// The rest of a read that is not a pass: a failure re-run, held or collected, a clock that ran out, or the count of a wait still open
function unpassed({ state, activity, ci }: ReturnType<typeof reopened>, { stage, verdict, prs, at, task }: Unpassed): Reduced {
  if (verdict.kind === 'failed') {
    const shown: StageCi = { ...ci, checks: verdict.checks }; // #914: the ✕ lines stay on the block while a re-run is awaited
    if (stage.rerunOnce === true && cannotRerun(verdict.failed, prs)) { // #598: a hold for a push or a maintainer ends on queueTimeout, logs fetched
      if (!queueOver(stage, ci, at)) return withoutRerun(state, activity, shown);
      return failedRead(state, { activity, ci: shown, at }, { ...stage, rerunOnce: false }, verdict.failed, prs);
    }
    return failedRead(state, { activity, ci: shown, at }, stage, verdict.failed, prs);
  }
  // #515, #598: only a wait still open times out, after the verdict, so the first read after a boot judges the checks that finished while the Hive was off
  const late = overdue(stage, fromReopen(activity, ci), verdict.checks, waitsOf(verdict), at);
  if (late.length > 0) return failCi(state, { activity, ci, task }, timeoutOutput(late), late);
  if (verdict.kind === 'awaiting') return awaited(state, activity, ci, verdict.workflows, verdict.checks);
  return counted(state, activity, ci, verdict);
}

/** A tick with no read (#834): the query failed or left a PR out, so only the clocks are judged, on the last read's checks (#598). With none yet
 * (after a boot, before the first read) only a no-PR wait's queue is; a noRerun hold is left to the next read, which has the failures to collect. */
export function ciClock(state: State, { activityId, at }: Extract<HiveEvent, { type: 'ciClock' }>): Reduced {
  const wait = waitOf(state, activityId);
  const stage = wait && stageOf(state.stages, wait.ci.stage);
  if (!wait || !stage || wait.ci.collecting) return none(state);
  const late = overdue(stage, fromReopen(wait.activity, wait.ci), wait.ci.checks ?? [], lastWaits(wait.ci), at);
  return late.length === 0 ? none(state) : failCi(state, wait, timeoutOutput(late), late);
}

/** The failed logs are in (#834): the wait ends failed. Only for a wait that is fetching them. */
export function ciFailed(state: State, { activityId, names, output }: Extract<HiveEvent, { type: 'ciFailed' }>): Reduced {
  const wait = waitOf(state, activityId);
  return wait?.ci.collecting ? failCi(state, wait, output, names) : none(state);
}

/** The activity's wait stopped (#834): the user's Stop or a sleep (stopCi), its activity deleted, or its task closed or deleted. The wait goes
 * and the activity is stopped, with no verdict and nothing to kill; the same state when nothing waits there, or when the CI is a wait's (#1183):
 * haltWait ends that whole. */
export function haltCi(state: State, activityId: string): State {
  const activity = state.activities.find((a) => a.id === activityId);
  if (activity?.ci === undefined || activity.wait !== undefined) return state;
  const { ci: _ci, ...rest } = activity;
  return withActivity(state, stoppedWork(rest));
}

/** A wait past a boot (#834): a log fetch in flight died with the Hive, so the next read decides again. */
export const uncollected = ({ collecting: _collecting, ...ci }: StageCi): StageCi => ci;
