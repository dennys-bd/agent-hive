import { activityOf, activityOfWorker, addUsage, commentPart, heldRun, recordOf, recordsOf, recordWithSession, taskOfWorker, usageOf, withActivity, withRecord } from './activities.js';
import type { Reduced } from './reducer-kit.js';
import { NO_USAGE, inFlow, runTime, sessionsOf, taskId, titled, workersOf } from './tasks.js';
import { type RecordedValue, recordedIssues } from './decomposition.js';
import { withLaunch } from './launch-pick.js';
import type { Activity, ActivityRecord, AgentId, CopiedKind, DocumentCopy, DocumentKind, DocumentWrite, DeleteActivityScope, Item, LaunchPick, PrSlice, Session, State, Task, TaskUsage, Worker } from './types.js';

// The record side of a task's runs (#629): its sessions, its usage, its result and its PRs, written to the records where tasks.ts wrote them
// on the task. New work lands in the live activity's record; a session already listed is updated in the record that holds it. Pure.

/** The live activity's record: where a task's new work lands. */
export function liveRecord(state: Pick<State, 'activities' | 'activityRecords'>, task: Task): ActivityRecord | undefined {
  const live = activityOf(state, taskId(task));
  return live && recordOf(state, live.id);
}

const withLive = (state: State, task: Task, change: (record: ActivityRecord) => ActivityRecord): State => {
  const record = liveRecord(state, task);
  return record ? withRecord(state, change(record)) : state;
};

const withSession = (state: State, task: Task, id: string, change: (session: Session) => Session): State => {
  const holder = recordWithSession(state, taskId(task), id);
  return holder ? withRecord(state, { ...holder, sessions: holder.sessions.map((s) => (s.id === id ? change(s) : s)) }) : state;
};

/** Session `id` put to work by a stage run in `stage` at `now` (#236): used again in the record holding it (the stage added unless it is already its last
 * one, a resume in the same stage, keeping its own agent), else appended to the live record, started now; a new one records `agent` (#925).
 * `launch`, the run's launch, replaces the session's when given (#907): Claude Code's --resume restores the agent the transcript last ran as, so a
 * resume from the list must pass it again. None keeps the session's: a process that went on into the next stage still runs as it started, and
 * a run with no agent of its own resumes a transcript that still names the last one. */
export function touchSession(state: State, task: Task, id: string, stage: string, now: string, agent: AgentId, launch?: LaunchPick): State {
  const launched = withLaunch(launch);
  if (recordWithSession(state, taskId(task), id)) {
    return withSession(state, task, id, (s) => ({ ...s, stages: s.stages.at(-1) === stage ? s.stages : [...s.stages, stage], lastUsedAt: now, ...launched }));
  }
  return withLive(state, task, (r) => ({ ...r, sessions: [...r.sessions, { id, startedAt: now, stages: [stage], lastUsedAt: now, agent, ...launched }] }));
}

/** Session `id` put to work by a free run at `now` (#812): a free session, a copy or a captured one has no stage prompt to go on with, so it
 * never writes `stages`, the one thing stageSession reads. One the record holds (a free one, or a stage run's resumed by hand) only moves its
 * lastUsedAt; a new one is appended to the live record, free and with no stage. It marks the stage on the live activity, so the task offers no
 * continue there until a stage run spawns. A new one records `agent` (#925) and `launch` (#257); one already listed keeps its own. */
export function touchFreeSession(state: State, task: Task, id: string, now: string, agent: AgentId, launch?: LaunchPick): State {
  const used = recordWithSession(state, taskId(task), id)
    ? withSession(state, task, id, (s) => ({ ...s, lastUsedAt: now }))
    : withLive(state, task, (r) => ({ ...r, sessions: [...r.sessions, { id, startedAt: now, stages: [], lastUsedAt: now, free: true, agent, ...withLaunch(launch) }] }));
  return markFreeRun(used, task);
}

/** The free run's mark on the live activity (#812): the task offers no continue on its stage until a stage run spawns. A Codex open sets it
 * alone; its session is recorded at its first SessionStart (#931). */
export function markFreeRun(state: State, task: Task): State {
  const live = activityOf(state, taskId(task));
  return live && inFlow(task) ? withActivity(state, { ...live, freeSessionStage: task.stage }) : state;
}

/** One turn counted (#248, #489, #617): the delta joins the live record's usage, in the part of the stage and agent the worker runs, as it
 * joins the budget; the transcript total becomes the baseline of the session it ran in, and a title the turn read names it, in the record
 * holding it. Claude Code has no way to clear a name. */
export function withTurn(state: State, task: Task, worker: Worker, total: number, delta: number, title?: string): State {
  const counted = withLive(state, task, (r) => ({ ...r, usage: addUsage(r.usage ?? NO_USAGE, worker, { tokens: delta, ms: 0, waitingMs: 0 }) }));
  return worker.sessionId === undefined ? counted : withSession(counted, task, worker.sessionId, (s) => ({ ...titled(s, title), tokens: total }));
}

/** The run's time not folded yet (#617): an in-place continuation already left what the run ran before on the stage it left. Boot closes a run
 * at its last hook, which can fall a few ms before the fold made in the same Stop: never below 0. */
export function runShare(worker: Worker, end: number): Pick<TaskUsage, 'ms' | 'waitingMs'> {
  const { ms, waitingMs } = runTime(worker, end);
  return { ms: Math.max(0, ms - (worker.foldedMs ?? 0)), waitingMs: Math.max(0, waitingMs - (worker.foldedWaitingMs ?? 0)) };
}

/** A run's time folded into the live record up to `end` (#248), in the total and in the worker's (stage, agent) part (#617): what the reducer
 * stores when the worker frees. */
export const withRun = (state: State, task: Task, worker: Worker, end: number): State =>
  withLive(state, task, (r) => ({ ...r, usage: addUsage(r.usage ?? NO_USAGE, worker, { tokens: 0, ...runShare(worker, end) }) }));

/** Where a worker running session `id` measures its first delta from (#248): the last total seen for it, in any record of the task. A resumed
 * transcript already holds the old turns, so starting from empty would count them again. A new session is listed nowhere: `{}`. */
export function sessionBaseline(state: Pick<State, 'activityRecords'>, task: Task, id: string | undefined): Pick<Worker, 'tokens'> {
  const tokens = id === undefined ? undefined : sessionsOf(state, taskId(task)).find((s) => s.id === id)?.tokens;
  return tokens === undefined ? {} : { tokens };
}

/** A task's totals right now (#248): every record's usage plus, for every worker running on it, the time so far, in the total and in the
 * worker's part (#617). Tokens are stored at every Stop, so they need no running share. The detail panel re-renders on the main window's
 * tick, so the time moves without a state write. */
export function taskTotals(state: Pick<State, 'workers' | 'activities' | 'activityRecords'>, task: Task, now: number): TaskUsage {
  const held = heldRun(activityOf(state, taskId(task))); // #617, #877: a held run's worker holds no activity; its run names it
  const running = [...workersOf(state, task), ...state.workers.filter((w) => w.id === held?.workerId)];
  return running.reduce((total, worker) => addUsage(total, worker, { tokens: 0, ...runShare(worker, now) }), usageOf(state, taskId(task)) ?? NO_USAGE);
}

/** `record` without the stage and time of the documents under `keys` (#1315): they belong to a text that is no longer there. */
export function withoutWrites(record: ActivityRecord, keys: readonly string[]): ActivityRecord {
  const { documents, ...rest } = record;
  if (documents === undefined) return record;
  const kept = Object.entries(documents).filter(([kind]) => !keys.includes(kind));
  return { ...rest, ...(kept.length === 0 ? {} : { documents: Object.fromEntries(kept) }) };
}

/** hive_done's result shallow-merged into the live record, a newer key winning (#99). */
export const withResult = (state: State, task: Task, result: Record<string, unknown>): State =>
  withLive(state, task, (r) => ({ ...withoutWrites(r, Object.keys(result)), result: { ...r.result, ...result } }));

/** hive_handoff's document in the live record (#1262), with its stage and time (#1315). */
export function withDocument(state: State, task: Task, kind: DocumentKind, text: string, { stage, at }: DocumentWrite): State {
  const write: DocumentWrite = { ...(stage === undefined ? {} : { stage }), at };
  return withLive(withResult(state, task, { [kind]: text }), task, (r) => ({ ...r, documents: { ...r.documents, [kind]: write } }));
}

/** One step of a decomposition's write (#865): `id` → its recorded value (#1260: a number or a source's own id), merged into the live record's result.decompositionIssues. */
export const withDecompositionIssue = (state: State, task: Task, id: string, value: RecordedValue): State =>
  withLive(state, task, (r) => ({ ...r, result: { ...r.result, decompositionIssues: { ...recordedIssues(r.result), [id]: value } } }));

/** `change` on the copy of the task's `kind` (#1262), in the live record, else the newest: a retry can come after the activity is gone. Any
 * earlier failure of that kind goes from every record, or it would show again. No `change` only clears it; a task with no record is left as it is. */
export function withCopy(state: State, id: string, kind: CopiedKind, change?: DocumentCopy): State {
  const records = recordsOf(state, id);
  const live = activityOf(state, id);
  const target = change === undefined ? undefined : (live && recordOf(state, live.id)) ?? records.at(-1);
  return records.reduce((next, record) => {
    const held = record.copies?.[kind];
    if (record.id !== target?.id && held?.failedAt === undefined) return next;
    const kept = commentPart(held ?? {});
    return withRecord(next, { ...record, copies: { ...record.copies, [kind]: { ...kept, ...(record.id === target?.id ? change : {}) } } });
  }, state);
}

/** The failure of the task's `kind` marked as closed by the user (#1315), in whichever record holds it; the document goes on saying it. */
export function withCopyDismissed(state: State, id: string, kind: CopiedKind): State {
  const holder = recordsOf(state, id).filter((r) => r.copies?.[kind]?.failedAt !== undefined).at(-1);
  if (holder === undefined) return state;
  const marked: DocumentCopy = { ...holder.copies?.[kind], isDismissed: true };
  return withRecord(state, { ...holder, copies: { ...holder.copies, [kind]: marked } });
}

/** A decomposed goal made an epic by the write that created its sub-issues (#556), stamped as the GitHub adapter stamps one (asEpic). The
 * task is found by id; an unknown one leaves the state itself. */
export function withEpic(state: State, id: string, epic: NonNullable<Item['epic']>): State {
  const task = state.tasks.find((c) => taskId(c) === id);
  return task ? { ...state, tasks: state.tasks.map((c) => (c === task ? { ...task, item: { ...task.item, epic } } : c)) } : state;
}

/** A PR appended once to the live record, open (#207): both hive_pr and the gh pr create detection may report it. A url reported again takes
 * hive_pr's slice, which the detection never has (#698); without one the record is the same object. The reporting session is written only
 * with a new url (#62): the session that opened the PR is the first to say so, and a later report never overwrites it. */
export const withPr = (state: State, task: Task, url: string, slice?: PrSlice, sessionId?: string): State =>
  withLive(state, task, (r) => {
    if (!r.prs?.some((pr) => pr.url === url)) return { ...r, prs: [...(r.prs ?? []), { url, state: 'open' as const, ...(slice ? { slice } : {}), ...(sessionId ? { sessionId } : {}) }] };
    return slice === undefined ? r : { ...r, prs: r.prs.map((pr) => (pr.url === url ? { ...pr, slice } : pr)) };
  });

// The record without the url; one left with no PR loses the key, as a record that never had one
function droppedPr({ prs = [], ...record }: ActivityRecord, url: string): ActivityRecord {
  const kept = prs.filter((pr) => pr.url !== url);
  return kept.length === 0 ? record : { ...record, prs: kept };
}

/** A PR unlinked by hand (#1082): off every record of the task, not only the live one, since a PR reported before an activity was deleted sits
 * in an older record (#208). The other PRs keep their order, slice and session. A task or url no record holds leaves the state itself. */
export function withoutPr(state: State, id: string, url: string): State {
  const holders = recordsOf(state, id).filter((r) => r.prs?.some((pr) => pr.url === url));
  return holders.reduce((acc, record) => withRecord(acc, droppedPr(record, url)), state);
}

/** Delete activity's record side (#208, #236, #629): every session of every record of the task moves to the main repo, or goes under
 * scope.session, as main's forget walked every session of the task. */
export const keepRecord = (state: State, task: Task, scope: DeleteActivityScope): State =>
  recordsOf(state, taskId(task)).reduce((acc, r) => withRecord(acc, { ...r, sessions: scope.session ? [] : r.sessions.map((s): Session => ({ ...s, repo: true })) }), state);

/** A session forgotten (#304), from the record holding it. */
export function withoutSession(state: State, task: Task, sessionId: string): State {
  const holder = recordWithSession(state, taskId(task), sessionId);
  return holder ? withRecord(state, { ...holder, sessions: holder.sessions.filter((s) => s.id !== sessionId) }) : state;
}

const unresumed = ({ sessionId: _sessionId, ...activity }: Activity): Activity => activity;

/** A session forgotten (#304, #494): off the record holding it, and off the activity's sessionId when it names it, so nothing resumes it. The
 * panel's clear and a clearSession stage's end share it. */
export function forgetSession(state: State, task: Task, sessionId: string): State {
  const live = activityOf(state, taskId(task));
  const forgot = live?.sessionId === sessionId ? withActivity(state, unresumed(live)) : state;
  return withoutSession(forgot, task, sessionId);
}

/** A spawn that never started (#283): the session its `new` run appended is forgotten, so the stage reads as not run and the task offers Start
 * again instead of a Continue on a transcript that never existed. A resumed session's entry is older and stays. The activity's sessionId falls
 * back to the last session left, as it was before the spawn. A claude session that never opened passes its own id: only its entry goes. */
export function forgetFailedSession(state: State, task: Task, worker: Worker, id = activityOf(state, taskId(task))?.sessionId): State {
  const holder = id === undefined ? undefined : recordWithSession(state, taskId(task), id);
  const failed = holder?.sessions.find((s) => s.id === id && s.startedAt === worker.startedAt);
  if (!holder || !failed) return state;
  const forgotten = withRecord(state, { ...holder, sessions: holder.sessions.filter((s) => s !== failed) });
  const live = activityOf(forgotten, taskId(task));
  if (!live || id !== live.sessionId) return forgotten; // a free session's own id (#283): the activity's sessionId is the stage run's
  const { sessionId: _sessionId, ...rest } = live;
  const previous = sessionsOf(forgotten, taskId(task)).at(-1)?.id;
  return withActivity(forgotten, { ...rest, ...(previous === undefined ? {} : { sessionId: previous }) });
}

// Whether a free run other than `worker` happened in the task's current visit (#812): another free session used since the entry (a task with no
// entry time counts any), or another free run still open. The failed run's own session is never one: its open moved its lastUsedAt
function otherFreeRun(state: State, task: Task, worker: Worker): boolean {
  const used = sessionsOf(state, taskId(task)).some((s) => s.free && s.id !== worker.sessionId && (task.enteredAt === undefined || s.lastUsedAt >= task.enteredAt));
  return used || workersOf(state, task).some((w) => w.id !== worker.id && w.freeSession && w.status !== 'empty');
}

/** A free run that never opened (#812), as forgetFailedSession: its entry goes, and unless another free run happened in this visit, the free
 * run's mark too, so a stage no free run touched keeps its continue. */
export function forgetFailedFreeRun(state: State, task: Task, worker: Worker): State {
  // a run that never learned its id (#931) has no entry to drop: never let the default read the stage run's id
  const forgotten = worker.sessionId === undefined ? state : forgetFailedSession(state, task, worker, worker.sessionId);
  const live = activityOf(forgotten, taskId(task));
  if (live?.freeSessionStage === undefined || otherFreeRun(forgotten, task, worker)) return forgotten;
  const { freeSessionStage: _free, ...rest } = live;
  return withActivity(forgotten, rest);
}

/** The session a run holds (#586): its own once a SessionStart named it; before that, a stage run's is its activity's, which the spawn set. A free
 * run's id comes with its open, so it has none to borrow. */
export const runSessionId = (state: Pick<State, 'activities'>, worker: Worker): string | undefined =>
  worker.sessionId ?? (worker.freeSession ? undefined : activityOfWorker(state, worker)?.sessionId);

// Whether `worker`'s run started session `id`: its entry was appended at the run's own start, the rule forgetFailedSession reads (#586)
const startedBy = (state: State, task: Task, worker: Worker, id: string): boolean =>
  sessionsOf(state, taskId(task)).some((s) => s.id === id && s.startedAt === worker.startedAt);

/** The exit of a task's run whose session never wrote a transcript (#586), as a failed spawn's (#283): the session this run started goes, so the
 * stage reads as not run, the task offers Start and no continue ever resumes it. A continued session is older than the run and stays, and so
 * does a free run's mark with it. An exit that left the run live (a Quit's) changes nothing. */
export function forgetUnwritten(before: State, event: { ptyId: string; noTranscript?: true }, reduced: Reduced): Reduced {
  if (!event.noTranscript) return reduced;
  const worker = before.workers.find((w) => w.runId === event.ptyId && w.status !== 'empty');
  if (!worker || reduced.state.workers.some((w) => w.runId === event.ptyId && w.status !== 'empty')) return reduced;
  const id = runSessionId(before, worker);
  const task = taskOfWorker(reduced.state, worker); // the task as exit left it, as spawnFailed reads it: one source, never two
  if (id === undefined || !task || !startedBy(reduced.state, task, worker, id)) return reduced;
  const state = worker.freeSession ? forgetFailedFreeRun(reduced.state, task, worker) : forgetFailedSession(reduced.state, task, worker, id);
  return { ...reduced, state };
}

/** One more stage run of `stage` on the task, in its live record (#742): a spawn, a restart, a continue and a feedback run each count, so the
 * count survives a restart and facts.jsonl's attempt reads it from the reduced state. */
export const withStageRun = (state: State, task: Task, stage: string): State =>
  withLive(state, task, (r) => ({ ...r, stageRuns: { ...r.stageRuns, [stage]: (r.stageRuns?.[stage] ?? 0) + 1 } }));
