
import { holdsDrain, inAction, inFlow, canRunIn, canMoveToStage, canSetWorkspace, canRemoveCreated, canDeleteActivity, taskId, taskRemovalBlocker, closesAt, stageOf, dueActions, enter, HIVE_SOURCE, isBlocked, markRemoved, mergeTasks, moveTask, onSource, renameSources, replaceSegment, resetOrder, resolveWorkspace, seenOne, sessionsOf, workersOf, withoutEnding } from './tasks.js';
import { setPriority } from './priority.js';
import { stampRead } from './fresh-blockers.js';
import { benchmarkReduce, isBenchmarkEvent } from './benchmark-reducer.js';
import { isLocked } from './benchmark/arms.js';
import { openRunOf, withBase, withLocal, withRunPick } from './task-runs.js';
import { withColumnWrite } from './column-write.js';
import { activityOf, activityOfWorker, resultOf, liveTaskId, pruneWork, recordTaskId, slugOf, taskOfActivity, taskOfWorker, withActivity, withForkSync, withLocalActivities, isPlainTerminal } from './activities.js';
import { stageRunLaunch } from './launch-pick.js';
import { forgetFailedFreeRun, forgetFailedSession, forgetUnwritten, touchSession, withDecompositionIssue, withEpic, withoutPr, withPr, withCopy, withCopyDismissed, withDocument, withResult, withTurn } from './record-kit.js';
import { liveDefaultAgent, ranAgent } from './agents.js';
import { decompositionTarget, decompositionWritten, TARGET_KEY } from './decomposition.js';
import { mergeRateLimits } from './rate-limits.js';
import { withPrStates } from './pull-requests.js';
import { isTrackedPrUrl } from './repo-host.js';
import type { AccountsConfig, ActivityRecord, SourceSync, SourceTree, Task, TaskBase, TaskPr, PrSlice, Flow, Effect, HiveEvent, HookPayload, RateLimits, Signal, Worker, State, Status, Item, RunPick } from './types.js';
import { APPROVAL_MINUTES_DEFAULT, DELETE_ACTIVITY_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIGNALS_DEFAULTS, SPAWN_FAILED } from './types.js';
import { pruneUsage } from './usage.js';
import { disableRule, dropExpiredDisables, enableRule, namedDisables } from './usage-rules.js';
import { boot, clearSessions, closeTerminals, createActivity, dismissCrash, exit, checkpointCaptured, capturedFirst, freeSessionDone, openLocalTerminal, openSession, openTerminal, quit, restart, restarting, restored, restoreFailed, restoring, continueStage, stageStarted, stop } from './runs.js';
import { isMergingNow } from './on-approve.js';
import { answer, answerFeedback, approvalExpired, approve, awaitApproval, extendApproval, returnToApproval, typeFeedback, withApprovalMerge } from './approval.js';
import { holdClosed, holdExpired, movedOn, releasedOnExit, releaseLeft, stopWithPlace, turnCame } from './semaphore-notice.js';
import { answersForm, asked, formOpened, hasOpenQuestion, keepsQuestion } from './question-wait.js';
import { askHandoff, needsHandoff, pendingEnd, withoutPending } from './handoff.js';
import { advance, atEnd, clearedRun, dismissError, type EndOf, keepsRun, retry, take, unrouted, withVerdict } from './transit.js';
import { exitOf, transitionByKey } from './transitions.js';
import { leaveFlow } from './leave-flow.js';
import { finishTask } from './finish.js';
import { beingDeleted, clearedError, deletingOf, continueInPlace, dropActivity, dropWorker, ensureActivity, emptyWorker, takeWorker, releaseWorker, liveWorker, none, occupiedCount, occupy, workerCount, patch, type Reduced, releaseRun, settleEntries, shouldWrite, slugTaken, unmarked, withError, withoutLeaving, withTask } from './reducer-kit.js';
import { clearLocalSession, copySession, dropCopiesAtBoot, forgetFailedLocal, forgetUnforked, forgetUnopenedLocal, newLocalSession, openLocalSession, settleCopy, withLocalTurn } from './session-copy.js';
import { clearSession, renameSession } from './session-clear.js';
import { canContinue, continueIntoHeld, fill, gateOf, startHeldRun } from './fill.js';
import { markForgotten, withSlept } from './slept.js';
import { captureSession, dropOrphanTerminals, forgetTerminal, recordCapturedSession, resumedStart, sleepTerminal, wakeTerminal } from './terminal-runs.js';
import { retryDue, settleWait, stopFailure } from './api-errors.js';
import { freedLostRuns, stageCommandEnded, stageCommandOutput, stageCommandStarted, stageCommandsRefused } from './stage-commands.js';
import { evaluateBroken, evaluateEnded, evaluateJudging, haltEvaluate } from './stage-evaluate.js';
import { holdsWorker } from './stage-agent.js';
import { ciClock, ciFailed, ciRead } from './stage-ci.js';
import { answerWait, haltWait, reconcileWaits, settleMerges, startWait } from './stage-wait.js';
import { reviewsRead } from './stage-reviews.js';
import { renameStages } from './stage-rename.js';
import { placeVanished } from './vanished-stages.js';
import { flatten } from './flows.js';
import { followEpics } from './epic-follow.js';
import { deleteWork, startDeleteActivity } from './delete-activity.js';
import { blockerSet, closeLeftChildren, closeRefsTo, linkParent, settleRefs } from './hive-blockers.js';
import { keptOutFor, letBackIn, splitPoll, withKeptOut } from './kept-out.js';
import { isUuid } from './uuid.js';

export { isFree } from './reducer-kit.js';
export { canSchedule, canStart, effectiveLimits } from './fill.js';
export type { Reduced } from './reducer-kit.js';

// idle_prompt is not here (#367): Claude Code sends it after a stretch of idleness that follows a Stop, which already decided whether the
// user has something to do, and after a background Stop it would turn yellow a worker whose subagent is still running
export const WAITING_NOTIFICATIONS: readonly string[] = [
  'permission_prompt', 'agent_needs_input', 'elicitation_dialog', 'elicitation_url_dialog',
];
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
// glab mr create's link (#1052): the first merge request link in its output; parsePrLink and the host check decide whether it is one
const MR_URL = /https:\/\/[^\s/]+\/[\w./-]+?\/-\/merge_requests\/\d+/;
export const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/; // Claude Code uses uuids; anything else came from another local process
export { isUuid, UUID } from './uuid.js'; // #347: their own module, so shim.ts reads a uuid without importing the reducer
export const SIGNALS: readonly Signal[] = ['green', 'yellow', 'red'];
export const STATUSES: readonly Status[] = ['empty', 'working', 'waiting', 'approval', 'backoff'];

export function initialState(maxConcurrent: number): State {
  return {
    signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent, workers: Array.from({ length: maxConcurrent }, emptyWorker), terminals: [], flows: [], stages: [], transitions: [], workspaces: [], sourceWorkspaces: {}, readBeforeStart: [], workspaceColors: {}, workspaceMachines: {}, workspaceCaps: {}, commands: {}, syncs: {}, trees: {}, tasks: [], activities: [], activityRecords: [], sourceOrder: [], usage: [], budget: {},
    usageRules: [], disabledRules: [], localCount: 0, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT,
    rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, // #805
    benchmark: { experiments: [] }, // #458
    semaphores: {}, // #798: the module publishes an entry per semaphore once the config is live
  };
}

/** The PR a PostToolUse's command opened: gh pr create's GitHub link (#207), or glab mr create's MR when its host is gitlab.com or one of
 * gitlabHosts (#1052). An MR on any other host is none, as hive_pr refuses it: the PR poll would never read it. */
export function extractPrUrl(command: string, response: unknown, gitlabHosts: readonly string[]): string | undefined {
  const text = typeof response === 'string' ? response : JSON.stringify(response ?? '');
  if (command.includes('gh pr create')) return text.match(PR_URL)?.[0];
  if (!command.includes('glab mr create')) return undefined;
  const url = text.match(MR_URL)?.[0];
  return url !== undefined && isTrackedPrUrl(url, gitlabHosts) ? url : undefined;
}

// hive_pr's url, create-task's pr and the state guards' links (#1044): repo-host.ts owns the shape
export { isPrUrl } from './repo-host.js';

/** Any local process can hit /hooks/event and the id reaches the panel and the log: only a plain id of a sane length is kept. */
export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

/** A hook is from a subagent or teammate, not the worker's own top-level turn, when the worker already recorded a
 * session id (from its first SessionStart) and this payload carries a different, well-formed one. A missing or
 * malformed payload id, or a worker that never recorded one, is today's behaviour: treated as the main session (#24). */
export function isChildSession(worker: Worker | undefined, payload: HookPayload): boolean {
  return isSessionId(worker?.sessionId) && isSessionId(payload.session_id) && payload.session_id !== worker.sessionId;
}

/** Every event, then the shutdown-when-done step (#233), on the state as the event and its fill left it, then the show epics' pass (#31),
 * then every hive task that left closed on its hive parent (#782).
 * Expired disables go first (#297), on the state as it stood before the event, so a rise the event brings is counted against a rule already
 * back on. */
export function reduce(state: State, event: HiveEvent): Reduced {
  // #672: then the sleeping runs, read across the whole reduction: a run freed by the event, its fill or the shutdown sweep
  const stepped = withSlept(state, event, drainForShutdown(step(dropExpiredDisables(state, Date.now()), event), Date.now()), Date.now());
  // #31: every show epic where its children now put it, whatever moved them: one pass, so no event has to wire it
  const epics = followEpics(stepped.state);
  // #782: a hive task gone in the step or in the epic pass, closed on its hive parent. After followEpics, so an epic that left in that pass
  // is marked on its own parent too; the parent epic reads the mark at the next reduction, as ended's isDue already waits for one. #1086: and
  // every ref to a hive task closed or gone, the epic pass's own included
  const tasks = settleRefs(closeLeftChildren(state.tasks, epics.state.tasks));
  const closed = tasks === epics.state.tasks ? epics.state : { ...epics.state, tasks };
  const reduced = closed === stepped.state ? stepped : { state: closed, effects: [...stepped.effects, ...epics.effects] };
  // #629: wherever a task left, its work went with it; #696: and the terminals of any activity gone, a removed workspace's local one included;
  // #727: and the worker of any commands run gone with it or dropped by the boot
  const { state: pruned, effects: dropped } = dropOrphanTerminals(freedLostRuns(pruneWork(reduced.state)), reduced.state);
  return pruned === reduced.state ? reduced : { ...reduced, state: pruned, effects: [...reduced.effects, ...dropped] };
}

// A disable or an enable the rules refused returns the state itself (#297): no fill then, as with any no-op. A lifted lock can open a job
// right away, like setBudget.
const refillIfChanged = (state: State, next: State): Reduced => (next === state ? none(state) : fill(none(next)));

// A run that ends frees its task (#381): a task its session held out of an action stage is acted on now, as after a stage's finish, not on the
// next poll, which can be the 5-minute idle one. Never during a Quit: its kills leave the state as the next boot must read it
const ended = (reduced: Reduced): Reduced => fill(reduced.state.cleanStop ? reduced : runActions(reduced.state, reduced.effects));

// A commands stage's answer (#755): once it changed something (the next command, or the stage's end and the move it made), the due actions
// and the fill follow, as after activityDeleted; an answer that changed nothing (an older pty, a Quit) is left as it is
const afterCommands = (state: State, reduced: Reduced): Reduced => (reduced.state === state ? reduced : fill(runActions(reduced.state, reduced.effects)));

// #1182: what may have brought a wait's merge in (PR states, a PR unlinked, a wait started by hand), judged at once: the due actions and the
// fill follow only when a wait moved, so a PR poll with nothing for a wait still starts nothing
function afterMerge(reduced: Reduced): Reduced {
  const judged = settleMerges(reduced.state);
  return judged.state === reduced.state ? reduced : fill(runActions(judged.state, [...reduced.effects, ...judged.effects]));
}

function step(state: State, event: HiveEvent): Reduced {
  if (isBenchmarkEvent(event)) return none(benchmarkReduce(state, event)); // #458: an experiment's life frees no worker and starts no job
  switch (event.type) {
    case 'boot': return dropCopiesAtBoot(state, boot(state)); // no fill: bootHive polls right after, and the source is the truth; opens on signals.onOpen, a saved red always red (#727), and that poll's fill resumes the tasks in flight (#224)
    case 'poll': return fill(poll(state, event)); // also where a dynamic red ages out: samples leave the window with time, a plan window passes its reset
    case 'blockersRead': { // #1256: a start read's entry as a re-read, then the stamp the fill's gate reads with the same Date.now() clock
      const read = none(stampRead(event.entry === undefined ? state : itemRead(state, { source: event.source, itemId: event.itemId, type: 'itemRead', entry: event.entry }), event.source, event.itemId, new Date().toISOString()));
      return event.fill === false ? read : fill(read); // a manual start's read leaves the start to the route, so its base, workspace and run picks hold
    }
    case 'itemRead': return afterCommands(state, none(itemRead(state, event))); // #686: a field write's re-read item; once its task changed, the due actions and the fill follow, as after a poll
    case 'blockerSet': return refillIfChanged(state, blockerSet(state, event)); // #56: a removed blocker may free a task a free worker can take
    case 'setMax': return fill(setMax(state, event.max));
    case 'setSignal': return fill(runActions({ ...state, signal: event.signal })); // #727: a looser workerless row acts at once
    case 'setSignals': return fill(runActions({ ...state, signals: event.signals })); // #727: idem, and a looser row may start work at once
    case 'setBudget': return fill(none({ ...state, budget: event.budget })); // raising the limit can open a job right away
    case 'setUsageRules': return fill(none({ ...state, usageRules: event.usageRules, disabledRules: namedDisables(state.disabledRules, event.usageRules, liveDefaultAgent(state)) })); // a disable never outlives its rule (#297)
    case 'disableRule': return refillIfChanged(state, disableRule(state, { source: event.source, percent: event.percent, until: event.until, ...(event.agent === undefined ? {} : { agent: event.agent }) }, Date.now()));
    case 'enableRule': return refillIfChanged(state, enableRule(state, event));
    case 'setDeleteActivity': return none({ ...state, deleteActivity: event.deleteActivity }); // no fill: what deleting an activity forgets never starts a job
    case 'setKeepDeletedOut': return none({ ...state, keepDeletedOut: event.keepDeletedOut }); // #1392: no fill: only what the next confirm starts from
    case 'setShutdownIdle': return none({ ...state, shutdownIdleMinutes: event.minutes }); // no fill: the window starts no job (#233)
    case 'setRateLimitWait': return none({ ...state, rateLimitWaitMinutes: event.minutes }); // no fill: the ceiling starts no job (#805)
    case 'setDefaultAgent': return none({ ...state, defaultAgent: event.agent }); // no fill: the default picks no task, only what a run records (#925)
    case 'setSemaphores': return releaseLeft({ ...state, semaphores: event.semaphores }); // #798: the module's snapshot, mirrored whole; #799: a held Stop whose pty left every line is let go; no fill, a semaphore starts no job
    case 'semaphoreTurn': return turnCame(state, event); // #799: the turn's notice; no fill, a turn frees no worker
    case 'setApprovalMinutes': return none({ ...state, approvalMinutes: event.minutes }); // no fill: the window starts no job (#268)
    case 'setKeepAwake': return none(setKeepAwake(state, event.on)); // no fill: keeping the machine awake starts no job (#226)
    case 'setShutdown': return fill(none(setShutdown(state, event.armed))); // arming no longer caps the signal (#727); the fill runs as after any setting
    case 'tick': return none(state); // nothing by itself: the final step reads the clock (#233)
    case 'setStages': return fill(setStages(state, event.flows, event.moves));
    case 'setWorkspaces': return fill(setWorkspaces(state, event)); // a task that resolved to none may be a candidate now
    case 'setWorkspace': return fill(none(setWorkspace(state, event.taskId, event.workspace))); // idem
    case 'hook': return settleCopy(state, event.ptyId, event.payload.hook_event_name, applyHook(state, event.ptyId, event.payload, event.gitlabHosts, event.branch, event.tokens, event.title)); // a copy's SessionStart or early end drops its temporary transcript (#587)
    case 'exit': return releasedOnExit(state, event.ptyId, settleCopy(state, event.ptyId, undefined, forgetUnforked(state, event.ptyId, forgetUnopenedLocal(state, event.ptyId, ended(forgetUnwritten(state, event, exit(state, event.ptyId))))))); // #586: forgotten before the fill, which must never continue it; #799: a held Stop is let go; #875: a copy that never forked leaves no entry
    case 'done': return done(state, event.ptyId, event.result, event.verdict, event.evidence); // no fill: nothing freed, nothing loosened
    case 'document': return none(documentSaved(state, event)); // #1262: no fill, no effects: a key of the task's result
    case 'documentCopied': return none(withCopy(state, event.taskId, event.kind, { commentId: event.commentId, url: event.url }));
    case 'documentCopyFailed': return none(withCopy(state, event.taskId, event.kind, { failedAt: event.at }));
    case 'documentCopyDismissed': return none(withCopyDismissed(state, event.taskId, event.kind));
    case 'documentCopyCleared': return none(withCopy(state, event.taskId, event.kind));
    case 'pr': return markPr(state, event.ptyId, event.url, event.slice); // no fill: a PR frees nothing
    case 'prUnlinked': return afterMerge(none(withoutPr(state, event.taskId, event.url))); // #1082: no fill, a PR frees no worker, unless what is left delivers a wait's merge (#1182)
    case 'prStates': return afterMerge(prStates(state, event.states)); // no fill: a merged PR frees no worker (#207), unless a wait moved on it (#1182)
    case 'ask': return ask(state, event.ptyId, event.question); // no fill: nothing freed
    case 'update': return liveWorker(state, event.ptyId) ? patch(state, event.ptyId, { progress: event.progress }) : none(state); // F5F62API-3: no fill, a line frees nothing
    case 'spawnFailed': return settleCopy(state, event.ptyId, undefined, ended(spawnFailed(state, event.ptyId, event.message))); // the worker frees; the failed task is out of the candidates, the next one may take it
    case 'setupStarted': return setupChanged(state, event); // no fill: a display state and a lock (#351)
    case 'setupStep': return setupChanged(state, event); // idem
    case 'setupEnded': return setupChanged(state, event); // idem: /open opens its session itself, the spawn path's worker is already there
    case 'activityDeleted': return fill(activityDeleted(state, event.activityId)); // the task may now be a candidate in a prompt stage, or have its activity deleted at once in a next delete-activity stage (#284)
    case 'deleteActivityFailed': return deleteActivityFailed(state, event.activityId, event.message); // no fill: nothing freed, nothing loosened
    case 'stageCommandEnded': return afterCommands(state, stageCommandEnded(state, event)); // #755: a passed stage moves the task on, as activityDeleted does
    case 'stageCommandsRefused': return afterCommands(state, stageCommandsRefused(state, event)); // #755: failed, nothing more runs
    case 'stageCommandStarted': return none(stageCommandStarted(state, event)); // #914: no fill: a time for the running block
    case 'stageCommandOutput': return none(stageCommandOutput(state, event)); // #914: idem
    case 'ciRead': return afterCommands(state, ciRead(state, event)); // #834: a passed wait moves the task on, as a commands stage's end does
    case 'ciClock': return afterCommands(state, ciClock(state, event)); // #834: only a timeout; #134: a routed failure moves the task, as a pass does
    case 'ciFailed': return afterCommands(state, ciFailed(state, event)); // #834; #134: a routed failure moves the task, as a pass does
    case 'reviewsRead': return afterCommands(state, reviewsRead(state, event)); // #1184: the wait may pass or leave on changesRequested, as on a CI read
    case 'stopWait': return none(haltWait(state, event.activityId)); // #1181: no fill: the task stops in its stage, nothing freed
    case 'evaluateJudging': return none(evaluateJudging(state, event)); // #877: no fill: a phase for the card
    case 'evaluateEnded': return afterCommands(state, evaluateEnded(state, event)); // #877: the worker frees and the verdict routes, as a commands stage's end
    case 'evaluateBroken': return afterCommands(state, evaluateBroken(state, event)); // #877: the worker frees; the task stops, no try spent
    case 'stopEvaluate': return fill(haltEvaluate(state, event.activityId)); // #877: the freed worker may take another task
    case 'decompositionIssue': return none(decompositionIssue(state, event)); // #865: no fill, no effects: a step of the write, recorded on the task
    case 'decompositionTarget': return none(decompositionTargetSet(state, event)); // #783: no fill, no effects: a record on the task, as decompositionIssue
    case 'decompositionPr': return none(withDecompositionPr(state, event)); // #1240: no fill, no effects, as decompositionIssue
    case 'approvalMerge': return none(withApprovalMerge(state, event)); // #1240: no fill, no effects: the task keeps awaiting
    case 'markEpic': return none(withEpic(state, event.taskId, event.epic)); // #556: no fill, no effects: an epic frees nothing; the approve that follows ends its run, followEpics places it once its children are known
    case 'forkSynced': return none(withForkSync(state, event)); // #854: no fill: a record of how the worktree started, nothing freed
    case 'sourceActionFailed': return sourceActionFailed(state, event.taskId, event.message, event.leaving); // no fill: the error keeps the task out of it (#286)
    case 'stop': return stopped(state, event); // close: hive_stop's (#314); cause: the sleep it is (#672)
    case 'forgetSlept': return none(markForgotten(state, event.ptyId)); // #672: withSlept drops the record and forgets the transcript; a run not yet exited is marked, so its exit records nothing
    case 'quit': return quit(state); // no fill: the Hive is going down (#283)
    case 'dismissCrash': return dismissCrash(state); // no fill: a display flag (#283)
    case 'error': return { state: { ...state, error: event.message }, effects: [] };
    case 'rateLimits': return fill(setRateLimits(state, event)); // a reading is an input of the gate: a window that reset can open a job, one that filled can close it
    case 'setAccounts': return setAccounts(state, event.accounts); // #957: fills only when it dropped the Claude windows
    case 'sourceQuota': return none(withSync(state, event.source, (s) => ({ ...s, quota: event.quota }))); // display and that source's backoff only: no fill, no effects
    case 'sourceBackoff': return none(withSync(state, event.source, (s) => withRetryWait(s, event.until))); // #812: no fill, no effects, like sourceQuota
    case 'pollFailed': return none(withSync(state, event.source, (s) => ({ ...s, error: event.message }))); // its tasks stay as they are
    case 'setSources': return none({ ...state, syncs: syncsFor(state.syncs, event.sources), trees: treesFor(state.trees, event.sources), ...keptOutFor(state, event.sources) }); // a removed source's tasks turn gone (started) or leave at the next poll (#568)
    case 'letBackIn': return none(letBackIn(state, event.source, event.itemId)); // #1392: no fill: its source's next poll brings the task
    case 'renameSources': return none(renameSources(state, event.renames)); // a save that renamed sources (#278): no fill; setSources and the poll follow
    case 'renameStages': return none(renameStages(state, event.renames)); // #861: no fill; setStages follows, and a running task reads its renamed stage at once
    case 'start': return start(state, event.itemId, event.base, event.workspace, event.local, event.runPick); // no fill: nothing loosened, so nothing else could open
    case 'continue': return continueStage(state, recordTaskId(state, event.activityId)); // no fill: nothing loosened (#283); a deleted activity's record too (#629)
    case 'restarting': return restarting(state, liveTaskId(state, event.activityId)); // no fill: a mark only (#283)
    case 'restart': return restart(state, liveTaskId(state, event.activityId), event.branch); // idem (#283)
    case 'stageStarted': return stageStarted(state, event); // no fill: a record only (#283)
    case 'checkpointCaptured': return checkpointCaptured(state, event); // no fill: a record only (#619)
    case 'restoring': return restoring(state, event.itemId); // no fill: a mark only, as restarting (#619)
    case 'restored': return restored(state, event); // no fill: the task stays as it was in its stage (#619)
    case 'restoreFailed': return restoreFailed(state, event.itemId); // no fill: only the mark goes (#619)
    case 'clearSessions': return clearSessions(state, event); // no fill: the fill never reads sessions (#283)
    case 'closeTask': return fill(closeTask(state, event.taskId, event.confirmed === true));
    case 'worktreeGone': return worktreeGone(state, event.activityId); // no fill, no effects: fill never looks at the path
    case 'deletingActivity': return deletingActivity(state, liveTaskId(state, event.activityId)); // no fill: nothing freed, one task less to pick
    case 'activityRemoved': return fill(activityRemoved(state, liveTaskId(state, event.activityId))); // the task may be a candidate again, here or in the stage it advanced to (#210)
    case 'activityKept': return activityKept(state, liveTaskId(state, event.activityId)); // no fill: nothing freed, nothing loosened
    case 'deletingTask': return deletingTask(state, event.taskId); // no fill: nothing freed, one task less to pick
    case 'taskDeleted': return fill(taskDeleted(state, event)); // one task less: what it held frees
    case 'moveTask': return fill(none({ ...state, tasks: moveTask(state.tasks, event.taskId, event.before) })); // a new position can change who takes the next free worker
    case 'resetOrder': return fill(none({ ...state, tasks: resetOrder(state.tasks, event.stage, state.sourceOrder, state) })); // idem; the source is read, never written
    case 'createTask': return fill(createTask(state, event)); // a new task in a prompt stage may take a free worker at once
    case 'setAuto': return event.auto ? fill(setAuto(state, event.taskId, true)) : setAuto(state, event.taskId, false); // turning auto on may hand a free worker the task at once
    case 'setPriority': return none(setPriority(state, event.taskId, event.to)); // #1394: no fill: an order change makes no task startable
    case 'openSession': return openSession(state, event); // no fill: a session appends a worker of its own and frees none (#459)
    case 'openTerminal': return openTerminal(state, event); // no fill: a terminal takes no worker (#283, #570)
    case 'copySession': return copySession(state, event); // no fill: a copy appends a worker of its own and frees none (#459, #587)
    case 'openLocalSession': return openLocalSession(state, event); // idem (#587)
    case 'newLocalSession': return newLocalSession(state, event); // idem (#590)
    case 'clearLocalSession': return clearLocalSession(state, event); // no fill: the fill never reads sessions (#587)
    case 'openLocalTerminal': return openLocalTerminal(state, event); // no fill: a terminal takes no worker (#292)
    case 'sleepTerminal': return sleepTerminal(state, event); // no fill: a terminal takes no worker (#696)
    case 'wakeTerminal': return wakeTerminal(state, event); // idem
    case 'forgetTerminal': return forgetTerminal(state, event); // idem
    case 'captureSession': return captureSession(state, event); // no fill: a free session takes no worker of the fill (#459, #696)
    case 'createActivity': return createActivity(state, event); // no fill: the work is born, no run starts (#629)
    case 'worktreeReady': return worktreeReady(state, event); // no fill: a task with auto off is never a candidate
    case 'moveToStage': return fill(moveToStage(state, event)); // any task with auto that entered a prompt stage may take a free worker (#366, #708)
    case 'leaveFlow': return leaveFlow(state, event.taskId); // #566: frees no worker, so no fill
    case 'finishTask': return fill(finishTask(state, event)); // #1393: a freed blocker may let another task start
    case 'approve': { // #1181: a wait's approval settles its condition, and a passed wait may enter an action stage
      const waited = answerWait(state, event.activityId, { kind: 'approve' });
      return waited === undefined ? fill(approve(state, liveTaskId(state, event.activityId), canContinue)) : afterCommands(state, waited); // a held worker goes on in place when canContinue allows (#321); else the fill decides
    }
    case 'feedback': return feedback(state, event);
    case 'extendApproval': return extendApproval(state, liveTaskId(state, event.activityId)); // no fill: nothing freed (#268)
    case 'stopClosed': return holdClosed(state, event.ptyId); // #799: no fill, nothing freed
    case 'approvalExpired': return fill(holdExpired(state, event.ptyId) ?? approvalExpired(state, event.ptyId)); // #799: a semaphore hold first; the held worker frees (#268)
    case 'retryDue': return retryDue(state, event.ptyId, event.until); // no fill: the worker kept its slot through the wait (#805)
    case 'retry': return afterCommands(state, retry(state, event.taskId) ?? none(state)); // #915: as a routed failure: the due actions and the fill follow
    case 'dismissError': return afterCommands(state, dismissError(state, event.taskId) ?? none(state)); // #354: as retry: a due stage action and the fill follow
  }
}

// Account-wide data, one reading per agent (#929). #957: a Claude reading counts only when its run started on the account selected now; the
// Hive's own carries none (the endpoint refuses a setup token), so it counts only on the machine's login, and a worker started before a switch
// carries the old account. From a worker it needs a live worker, as with hooks (any local process can post to the route); the Hive's own
// reading never passes through a route. The plan rules read it through limits(); the reducer wraps it in fill. `replace` is the user's
// refresh, or Codex's first reading from another machine (#1334): a fresh read taken whole, because the merge keeps the higher percent inside a window and a bigger plan lowers it without moving the
// reset. A worker's snapshot can be hours old, so it is always merged. Only the event's own agent's reading changes.
function setRateLimits(state: State, { agent, ptyId, rateLimits, replace = false, account }: Extract<HiveEvent, { type: 'rateLimits' }>): Reduced {
  if (agent === 'claude' && account !== state.accounts?.claude) return none(state);
  const readings = state.rateLimits ?? {};
  const kept = (reading: RateLimits): Reduced => none({ ...state, rateLimits: { ...readings, [agent]: reading } });
  const merged = mergeRateLimits(readings[agent], rateLimits);
  if (ptyId === undefined) return kept(replace ? rateLimits : merged);
  const worker = state.workers.find((s) => s.runId === ptyId);
  return !worker || worker.status === 'empty' ? none(state) : kept(merged);
}

// #957: the Claude windows belong to the account they were read on, so a different Claude member drops them and fills, a reading being an
// input of the gate. Any other member keeps them: only Claude's accounts decide whose windows the Hive keeps
function setAccounts(state: State, accounts: AccountsConfig): Reduced {
  const next: State = { ...state, accounts };
  if (state.accounts?.claude === accounts.claude) return none(next);
  const { claude: _claude, ...others } = state.rateLimits ?? {};
  return fill(none({ ...next, rateLimits: others }));
}

// The human override: no signal, cap, budget or `after` check; the task runs in the stage it is in. Unknown, running, deleting or
// leaving (#286) task, or one awaiting approval (approve or feedback moves it, #268), or running a stage action (#755, #834): unchanged; a non-auto task starts like any other (#283). A delete-activity stage acts at once, with no worker and whatever the blockers (they are about starting work), and never
// gets a base; a commands stage too, and an evaluate stage (#877), keeping the popup's base and switch for its worktree (#755). A wait starts over, with a new clock and no re-run spent (#834), unless the handoff its end asked for is queued (#1191). A prompt stage, or a wait with that handoff, needs an unblocked task; with a free worker it takes it, without one it opens a worker over the cap that leaves
// when its own worker ends: maxConcurrent is untouched and the extra worker is a draining one, as a setMax below the occupied count leaves
// behind (#116). The popup's base (#131) is written before occupy, so the spawn effect carries it; null (the popup's default) drops a saved
// one; absent (a task with a worktree, started with no popup) keeps it. A task with no workspace starts nothing; the popup's workspace is saved
// with the start (#179).
function start(state: State, itemId: string, taskBase?: TaskBase | null, workspace?: string, local?: boolean, runPick?: RunPick): Reduced {
  const found = state.tasks.find((c) => taskId(c) === itemId);
  const picked = found && workspace !== undefined ? withWorkspace(state, found, workspace) : found && { state, task: found }; // the popup's choice (#179)
  // #1393: a manual start replaces an end that failed
  const placed = picked?.task.ending === undefined ? picked : { state: withTask(picked.state, withoutEnding(picked.task)), task: withoutEnding(picked.task) };
  const task = placed?.task;
  const stage = task && stageOf(state.stages, task.stage);
  const activity = activityOf(state, itemId);
  if (!placed || !task || !stage || task.item.epic !== undefined || activity?.workerId !== undefined || activity?.deleting || inAction(activity) || task.leaving || activity?.approval || activity?.setup) return none(state); // setup: #351; #31: a show epic never runs
  if (resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks) === undefined) return none(state); // the route asks for one first (#179)
  // a manual start clears the last failure (spawn, delete activity or a commands stage's) and tries again
  if (stage.action === 'deleteActivity') return startDeleteActivity(clearedError(state, task), task);
  const isHandoff = stage.action === 'wait' && canRunIn(stage, activity); // #1191: the handoff its wait asked for runs like a prompt
  if (stage.action === 'wait' && !isHandoff) return afterMerge(startWait(placed.state, task)); // #1181: no worker, no worktree; startWait clears the last stop and error itself; #1182: its PRs may be merged already
  // #1191: a handoff queued for a session still open in the user's run waits for it to close: never a second process on it
  const asked = activity?.handoffPending === undefined ? undefined : activity.handover?.sessionId;
  if (asked !== undefined && openRunOf(task, placed.state, { id: asked })) return none(state);
  const isHeld = holdsWorker(stage); // #755, #877: a commands or evaluate stage runs in the worktree, holding a worker
  if (!isHeld && (!canRunIn(stage, activity) || isBlocked(task.item))) return none(state); // a prompt, or a wait's handoff (#1191)
  const retried = clearedError(placed.state, task);
  const taken = slugTaken(retried, task);
  if (taken) return none(taken); // before a worker opens over the cap (#116)
  const born = ensureActivity(retried, task);
  if (!born) return none(state);
  const chosen = withActivity(born.state, withRunPick(withLocal(withBase(born.activity, taskBase), local), isHeld ? undefined : runPick)); // the popup's base and switch (#131, #444) and the run picks (#290), on the activity so the spawn carries them
  const { state: opened, index } = takeWorker(chosen); // a free worker, else one over the cap (#116)
  return isHeld ? startHeldRun(opened, task, index, 'manualStart', stage) : occupy(opened, index, task, stage, 'manualStart'); // #755, #727: a held run in the worktree the base and switch decide
}

// A task created in the Hive (#132): the next local number (never reused: localCount only grows), entered into the stage like a polled task
// (enteredAt now, so `after` counts from creation) and appended right after the stage's last task, unpinned. `local` keeps it off every source
// write and out of the poll's merge. Unknown stage: nothing (the route checked; a race is a no-op). With pr (#67) the task holds that PR
// from birth, in a record with no live activity: the shape a deleted activity leaves, which taskOfPr, prsOf and the PR poll already read.
// No stage (#566): the task is outside the flow, never entered, appended to the list. With a parent that is a task in the state the new task
// is its child (#782, linkParent); an unknown one is ignored, as an unknown workspace. With epic it is born an epic (#783): a decomposition's
// inner node or root task never runs.
function createTask(state: State, { title, body, stage: name, prefix, workspace, auto, url, origin, pr, parent, epic }: Extract<HiveEvent, { type: 'createTask' }>): Reduced {
  const stage = name === undefined ? undefined : stageOf(state.stages, name);
  if (name !== undefined && !stage) return none(state);
  const n = state.localCount + 1;
  const own: Item = { itemId: `local:${n}`, id: `${prefix}-${n}`, title, body, url: url ?? '', ...(origin === undefined ? {} : { origin }), ...(epic === undefined ? {} : { epic }) }; // #756: a copy of a source's issue keeps its link; #783: born an epic, so this reduction's fill skips it
  const { tasks, item } = linkParent(state.tasks, own, parent); // #782: the parent lists it first, so the insert below reads the tasks it changed
  const placed = workspace !== undefined && state.workspaces.includes(workspace) ? { workspace } : {}; // a known workspace only (#179)
  const born: Task = { item, boardColumn: '', created: true, auto, ...placed };
  const task = stage ? enter(born, stage) : born;
  // "End of its stage" is right after the last task of that stage, as moveTask reads it; an empty stage appends to the list
  const at = stage ? tasks.reduce((end, c, i) => (c.stage === stage.name ? i + 1 : end), tasks.length) : tasks.length;
  const held: ActivityRecord | undefined = pr && { id: pr.recordId, taskIds: [item.itemId], sessions: [], prs: [{ url: pr.url, state: 'open' }] };
  const activityRecords = held === undefined ? state.activityRecords : [...state.activityRecords, held];
  return none(settleEntries(state.tasks, { ...state, localCount: n, tasks: [...tasks.slice(0, at), task, ...tasks.slice(at)], activityRecords }));
}

// The auto switch (#164, #573): off takes the task out of the fill, the delete-activity stages (unless nonAutoTasks, #496) and every automatic
// prompt, but not out of a wait, which holds no worker (#304); a worker already running is left to finish its stage. Unknown
// task: nothing (the route refused it; a race is a no-op).
// On hands the task back to the fill, which never picks a stopped activity, so its stopped mark goes (#892); off leaves the mark. A failure's
// stop keeps it: its error still bars the fill until a manual start or retry, and the mark is what shows that stop.
function setAuto(state: State, id: string, auto: boolean): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  if (!task) return none(state);
  const switched = withTask(state, { ...task, auto, autoByHand: true }); // #688: either way, so the poll never undoes the hand
  const activity = auto ? activityOf(state, task.item.itemId) : undefined;
  if (!activity?.stopped || activity.error !== undefined) return none(switched);
  const { stopped: _stopped, stoppedAt: _stoppedAt, ...unstopped } = activity;
  return none(withActivity(switched, unstopped));
}

// POST /tasks/:id/worktree created the non-auto task's worktree (#164): where it is, its branch, and the base the popup chose (null = the
// default, which drops a saved one). The worktree button turns into the session button.
function worktreeReady(state: State, { activityId, path, branch, base, local }: Extract<HiveEvent, { type: 'worktreeReady' }>): Reduced {
  const activity = state.activities.find((a) => a.id === activityId);
  const task = taskOfActivity(state, activityId);
  if (!activity || !task) return none(state);
  const { base: _saved, worktreeGone: _gone, ...rest } = activity; // the path is written again: the mark goes (#208)
  const workspace = resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks); // frozen with the worktree (#179)
  const frozen = workspace === undefined ? state : withTask(state, { ...task, workspace });
  return none(withActivity(frozen, withLocal({ ...rest, worktree: path, branch, ...(base ? { base } : {}) }, local)));
}

// The worktree setup on the task (#351): started with its console channel, a step, ended. A start is a new attempt, so the last failure and
// its rows (lastSetup, #390) go, as a manual start clears them; setupEnded keeps a setup with a failed row as lastSetup; setupEnded's error is the /open path's failure, kept where a failed spawn keeps its own. An unknown task, or
// a step with no setup (a stale one), changes nothing.
function setupChanged(state: State, event: Extract<HiveEvent, { type: 'setupStarted' | 'setupStep' | 'setupEnded' }>): Reduced {
  const activity = state.activities.find((a) => a.id === event.activityId);
  const task = taskOfActivity(state, event.activityId);
  if (!activity || !task) return none(state);
  if (event.type === 'setupStarted') {
    const { error: _error, lastSetup: _lastSetup, ...retried } = activity;
    return none(withActivity(state, { ...retried, setup: { consoleId: event.consoleId, rows: event.rows } }));
  }
  if (event.type === 'setupStep') {
    if (!activity.setup) return none(state);
    const setup = { consoleId: activity.setup.consoleId, rows: event.rows, ...(event.step === undefined ? {} : { step: event.step }) }; // #390: replaces both
    return none(withActivity(state, { ...activity, setup }));
  }
  const { setup, ...rest } = activity;
  const isFailed = setup?.rows.some((row) => row.status === 'failed') === true; // #390: the dialog shows a failed setup once its mark is gone
  return none(withActivity(state, {
    ...rest, ...(event.error === undefined ? {} : { error: event.error }), ...(isFailed && setup ? { lastSetup: { consoleId: setup.consoleId, rows: setup.rows } } : {}),
  }));
}

// The user's answer to a stage awaiting approval (#268, #134): to its own stage, a held worker goes on in place with the transition's prompt
// and the user's own open session has it typed in (#483); otherwise the feedback transition is taken like a stage end, and the task, in its
// destination with its handover, starts now like a manual start (past the signal, the cap and the budget, #116) or waits for the fill. A wait's
// feedback (#1181) only ever fires its transition: no session holds a wait, so nothing is typed in.
function feedback(state: State, { activityId, text, start: now }: Extract<HiveEvent, { type: 'feedback' }>): Reduced {
  const id = liveTaskId(state, activityId);
  if (isMergingNow(activityOf(state, id))) return none(state); // #1240: the host is taking a merge: the route refused it first
  const waited = answerWait(state, activityId, { kind: 'feedback', text });
  const answered = waited === undefined ? answerFeedback(state, id, text) ?? typeFeedback(state, id, text) : undefined;
  if (answered) return answered;
  const routed = waited === undefined ? answer(state, id, { trigger: 'feedback', feedback: text }, canContinue) : runActions(waited.state, waited.effects);
  if (routed.state === state) return routed;
  // #1191: the wait ended and the open session is writing its handoff: a start here would begin the wait again and drop the feedback
  const after = activityOf(routed.state, id);
  const isBeingWritten = after?.handoffPending !== undefined && after.handover === undefined;
  if (!now || isBeingWritten) return fill(routed);
  const started = start(routed.state, id);
  return started.state === routed.state ? fill(routed) : { state: started.state, effects: [...routed.effects, ...started.effects] };
}

// Right-click → move to (#164) or a drag across stages (#366): a task canMoveToStage allows enters any other Hive stage (fresh enteredAt,
// unpinned) and keeps its auto setting. The source is shown the target's first `from`, the column the Hive reads as "entering that stage",
// when the task has a source to be written to. A drag's `drop` then pins it where it landed (#123), before `before` or at the end of the
// target stage; a menu move has none and keeps the task's array position.
function moveToStage(state: State, { taskId: id, stage: name, drop }: Extract<HiveEvent, { type: 'moveToStage' }>): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  const target = stageOf(state.stages, name);
  if (!task || !target || target.name === task.stage || !canMoveToStage(task, state)) return none(state);
  const [entry] = onSource(target.from, task.item.source) ?? []; // the task's source's first door (#180)
  const write = shouldWrite(task, entry);
  const written = write ? withColumnWrite(task, entry, new Date().toISOString()) : task; // #889: marked until a poll shows the new column
  const entered = withTask(state, { ...enter(written, target), placedByHand: true }); // #670: the hand wins over the entry property
  const tasks = drop ? moveTask(entered.tasks, id, drop.before) : entered.tasks; // `before` is in the target stage now: the route checked it
  return { state: returnToApproval(state.tasks, unrouted(settleEntries(state.tasks, { ...entered, tasks }), id)), effects: write ? [{ type: 'setColumn', itemId: id, column: entry }] : [] }; // #134: a move by hand drops the tries and the arrow
}

/** The Comb's sources by name (#180): a kept source keeps its status, a new one starts empty, a removed one goes. What setSources and the
 * server's boot seeding share. */
export const syncsFor = (current: Record<string, SourceSync>, names: string[]): Record<string, SourceSync> =>
  Object.fromEntries(names.map((name) => [name, Object.hasOwn(current, name) ? current[name] : {}]));

/** The kept sources' trees (#1213): a removed source's go, and a new one has none until its first poll. */
export const treesFor = (current: Record<string, SourceTree>, names: string[]): Record<string, SourceTree> =>
  Object.fromEntries(Object.entries(current).filter(([name]) => names.includes(name)));

// The source's status through `change`; a source the Comb no longer has (a poll that outlived its removal) records nothing.
function withSync(state: State, source: string, change: (status: SourceSync) => SourceSync): State {
  return Object.hasOwn(state.syncs, source) ? { ...state, syncs: { ...state.syncs, [source]: change(state.syncs[source]) } } : state;
}

// #812 decision 3: the later of the stored wait and `until`, so no caller reopens a source another asked to hold. An unparsable `until` asks
// nothing: no reader could compare it, and syncOf would drop it on the next boot
function withRetryWait(status: SourceSync, until: string): SourceSync {
  const at = Date.parse(until);
  if (Number.isNaN(at) || Date.parse(status.backoffUntil ?? '') >= at) return status;
  return { ...status, backoffUntil: until };
}

// A source's listing (#180) merges only its own tasks, swaps its ids in the source order and stamps when it answered, clearing its error and its rate-limit wait (#812).
// No source (#132) merges nothing but still settles a removed source's tasks and runs the deletions: the poll drives the fill and `after`.
function poll(state: State, { source, items, reads, tree: read }: Extract<HiveEvent, { type: 'poll' }>): Reduced {
  const sources = Object.keys(state.syncs);
  if (source === undefined) { const settled = withoutLeft(state, markRemoved(state.tasks, sources, state)); return runActions(settled.state, settled.effects); }
  if (!sources.includes(source)) return none(state);
  const { entering: listed, tree } = splitPoll(state, source, items, read); // #1392: here and not in the adapter, so a poll that began before a delete brings nothing back
  const order = replaceSegment(state.sourceOrder, source, listed.map((c) => c.item.itemId)); // what resetOrder sorts by; never written back
  const polledAt = new Date().toISOString();
  const merged = withoutLeft(state, mergeTasks(state.tasks, state.flows, { source, items: listed, ...(reads === undefined ? {} : { reads }) }, sources, order, state, polledAt));
  return runActions(returnToApproval(state.tasks, settleEntries(state.tasks, {
    ...withSync(merged.state, source, ({ error: _error, backoffUntil: _backoffUntil, ...status }) => ({ ...status, polledAt })), sourceOrder: order, error: undefined,
    ...(tree === undefined ? {} : { trees: { ...state.trees, [source]: tree } }), // #1213: a failed member read keeps the last ones
  })), merged.effects);
}

// #568: the tasks a poll let go (never started, closed on its source, of a removed source) leave as dropTask drops them: their relations closed
// (#56), their terminals with them. None holds a worker: a held closed read keeps its task
function withoutLeft(state: State, tasks: Task[]): Reduced {
  const kept = new Set(tasks.map(taskId));
  return state.tasks.filter((c) => !kept.has(taskId(c))).reduce<Reduced>((r, left) => {
    const dropped = dropTask(r.state, left);
    return { state: dropped.state, effects: [...r.effects, ...dropped.effects] };
  }, none({ ...state, tasks }));
}

// #686: one item re-read after a field write: its task (this source's, by item id) as the poll would leave it, through the poll's own one-task
// step; no other task, no source order, no sync stamp. An item that is no task, or a task the step leaves as it is, leaves the state as it is
function itemRead(state: State, { source, itemId, entry }: Extract<HiveEvent, { type: 'itemRead' }>): State {
  const task = state.tasks.find((c) => taskId(c) === itemId && c.item.source === source);
  if (task === undefined) return state;
  const seen = seenOne(task, entry, state.flows, state, new Date().toISOString()); // #889: a re-read is held to the poll's stale-read rule
  return seen === undefined || seen === task ? state : returnToApproval(state.tasks, settleEntries(state.tasks, { ...state, tasks: state.tasks.map((c) => (c === task ? seen : c)) })); // #568: undefined only for an unlisted entry, which a re-read never is; the guard narrows the type
}

// The tasks of a stage the save removed go where destinationOf says (#861, vanished-stages.ts): a stopped one enters its destination through
// settleEntries, keeping its activity; one a run holds is placed with no entry and halts at its run's end. A stage turned into
// deleteActivity acts now. A wait follows what its stage became (#1181).
function setStages(state: State, flows: Flow[], moves?: Record<string, string>): Reduced {
  const { stages, transitions } = flatten(flows);
  const placed = placeVanished(state, flows, moves);
  const staged = settleEntries(placed.before, { ...placed.state, flows, stages, transitions });
  const merged = settleMerges(staged); // #1182: before the waits are reconciled, whose passed would end one ahead of a merged transition this save adds
  const reconciled = reconcileWaits(merged.state);
  return runActions(reconciled.state, [...placed.effects, ...merged.effects, ...reconciled.effects]);
}

// The Comb's workspaces, each source's default and each workspace's command names and colours, from the config on every save (#179, #180, #300, #78).
function setWorkspaces(state: State, { workspaces, sourceWorkspaces, commands, workspaceColors, workspaceMachines, workspaceCaps, readBeforeStart, end }: Extract<HiveEvent, { type: 'setWorkspaces' }>): Reduced {
  return none(withLocalActivities({ ...state, workspaces, sourceWorkspaces, commands, workspaceColors, workspaceMachines, ...(workspaceCaps === undefined ? {} : { workspaceCaps }), ...(readBeforeStart === undefined ? {} : { readBeforeStart }), ...(end === undefined ? {} : { end }) })); // an activity's workspace and machine (#931) are frozen at its birth (#629); #1256, #1401: an event without the list or the caps keeps the state's
}

// The task with `name` as its workspace, when it may still change and the Comb has it (#179); undefined otherwise. An activity born in
// another workspace goes (#629): its workspace is frozen at birth, so the next run's is born in the new one.
function withWorkspace(state: State, task: Task, name: string): { state: State; task: Task } | undefined {
  if (!canSetWorkspace(task, state) || !state.workspaces.includes(name)) return undefined;
  const moved: Task = { ...task, workspace: name };
  const live = activityOf(state, taskId(task));
  return { state: withTask(live && live.workspace !== name ? dropActivity(state, task) : state, moved), task: moved };
}

// Right-click › Workspace (#179): nothing unless the task exists, may still change workspace and the name is a Comb workspace.
function setWorkspace(state: State, id: string, name: string): State {
  const found = state.tasks.find((c) => taskId(c) === id);
  const placed = found && withWorkspace(state, found, name);
  return placed === undefined ? state : placed.state;
}

// The first move of a due action stage (#755, #834): delete the activity or start the wait; a commands stage is the fill's (#727)
function startAction(state: State, task: Task): Reduced {
  const action = stageOf(state.stages, task.stage)?.action;
  return action === 'wait' ? startWait(state, task) : startDeleteActivity(state, task);
}

// A stage a task was started in, as runActions remembers it
const startKey = (task: Task): string => JSON.stringify([taskId(task), task.stage]);

// Every stopped task whose action stage is due (#755: was runDeletions), in source order, its effects after `effects`. poll and setStages run
// it, and so do finish, activityDeleted, a commands stage's answer and a passed wait (#284, #834): a task that ends a stage into an action stage
// is acted on in that same reduction, before a poll can find its item gone from the source and mark it missing (#212). Each pass first judges
// the waits' merges (#1182), one just started included. Passes repeat until none is due: a deleting task or one holding a stage action is never
// due again and a slug refusal leaves its error on the task. A wait whose PRs are merged ends as it starts, and transitions may loop, so a task
// starts in a stage once per event (`started`); the next event takes the loop's next lap. Workerless stages act only while the signal's row
// lets them (#727).
function runActions(state: State, effects: Effect[] = [], started: ReadonlySet<string> = new Set()): Reduced {
  const judged = settleMerges(state);
  const so: Reduced = { state: judged.state, effects: [...effects, ...judged.effects] };
  const now = Date.now();
  const due = dueActions(so.state, now, gateOf(so.state, now).behaviour.workerless).filter((task) => !started.has(startKey(task))); // #727: the signal's workerless row
  if (due.length === 0) return so;
  const passed = due.reduce<Reduced>((r, task) => {
    const next = startAction(r.state, task);
    return { state: next.state, effects: [...r.effects, ...next.effects] };
  }, so);
  return passed.state === so.state ? passed : runActions(passed.state, passed.effects, new Set([...started, ...due.map(startKey)]));
}

// Changing the cap is about the automation's workers (#459): a free session lives among the workers but outside the cap, so it is kept as
// it is, never counted and never marked draining.
function setMax(state: State, max: number): Reduced {
  const occupied = workerCount(state.workers);
  const room = Math.max(0, max - occupied);
  let occupiedSeen = 0;
  let emptyKept = 0;
  const kept = state.workers.flatMap<Worker>((s) => {
    if (s.freeSession) return [s];
    if (s.status !== 'empty') {
      const draining = occupiedSeen++ >= max;
      return [draining ? { ...s, draining: true } : { ...s, draining: undefined }];
    }
    if (emptyKept >= room) return [];
    emptyKept += 1;
    return [s];
  });
  const extra = Array.from({ length: room - emptyKept }, emptyWorker);
  return none({ ...state, maxConcurrent: max, workers: [...kept, ...extra] });
}

// hive_done from the worker: the next Stop of this run ends the stage, by its verdict when it gave one (#134). A result is shallow-merged into
// its activity's record (a newer key wins, #629), the verdict as result.verdict, so every later stage reads it as {result.<path>} (#99).
// Unknown or empty worker: ignored; a free session advances its task at once instead (#283), or, when its stage has no exit for the end, only
// records the plain result (#339).
function done(state: State, ptyId: string, result?: Record<string, unknown>, verdict?: string, evidence?: string): Reduced {
  const worker = liveWorker(state, ptyId);
  if (!worker) return none(state);
  const ended = withVerdict(result, verdict, evidence);
  if (worker.freeSession) return freeSessionDone(state, worker, ended, verdict, result);
  const task = taskOfWorker(state, worker);
  const merged = ended && task ? withResult(state, task, ended) : state;
  return patch(merged, ptyId, { done: true, verdict });
}

// The PR the worker opened, told through hive_pr or seen as a `gh pr create` on PostToolUse: the task appends it as open, once (both
// channels can report the same PR, #207) in its activity's record (#629). The status stays the run's: review is the task's state, read from
// the records once no session works (#663). A link already there keeps its state. The reporting worker's session goes with it (#62), so the
// PR page can say which session opened it.
function markPr(state: State, ptyId: string, url: string, slice?: PrSlice): Reduced {
  const worker = liveWorker(state, ptyId);
  const task = worker && taskOfWorker(state, worker);
  if (!worker || !task) return none(state);
  // #1284: a PR opened beside an open question answers nothing: the wait stays
  const told = hasOpenQuestion(worker) ? state : patch(state, ptyId, { question: undefined, lastEvent: { kind: 'pr' } }).state;
  return none(withPr(told, task, url, slice, worker.sessionId));
}

// hive_handoff's write (#1262): the document replaces the one of its kind in the live record's result. The run goes on
function documentSaved(state: State, { ptyId, kind, text, at }: Extract<HiveEvent, { type: 'document' }>): State {
  const worker = liveWorker(state, ptyId);
  const task = worker && taskOfWorker(state, worker);
  return worker && task ? withDocument(state, task, kind, text, { stage: worker.stage ?? task.stage, at }) : state; // #1315: a free session's worker has no stage
}

// The PR query's answer (#207): each task's PRs take the states read. No worker changes: the task state reads the records (#663)
function prStates(state: State, states: TaskPr[]): Reduced {
  return none({ ...state, activityRecords: withPrStates(state.activityRecords, states) });
}

// hive_ask: the worker's own question, yellow at once. The worker then asks it, in its question form or in chat, ending its turn; that Stop and
// the agent's Notifications keep it (applyHook). A prompt, the form's end (#1284) or, in chat, the worker's own next tool clears it.
function ask(state: State, ptyId: string, question: string): Reduced {
  const worker = liveWorker(state, ptyId);
  return worker ? patch(state, ptyId, asked(worker, question)) : none(state);
}

// The worker never started (a pty that would not spawn, a worktree git refused): as exit, and the task carries the message and leaves the
// candidates until a manual start; the bar shows it too. No automatic retry: the same fill would fail the same way, in a tight loop.
// Its exit stops the task too (#283), and the session its new run appended goes: the stage reads as not run, so the task offers Start again.
// The activity's error is marked SPAWN_FAILED so the page can tell a start's failure from the others' (#945); the bar keeps the raw text.
function spawnFailed(state: State, ptyId: string, message: string): Reduced {
  const terminal = state.terminals.find((s) => s.terminalId === ptyId);
  // A terminal is the bar only (#283). Its first open never ran: it goes, with whatever files its spawn made; a wake's failure sleeps it
  // again and a command's run leaves, as their exit does (#696)
  if (terminal !== undefined && isPlainTerminal(terminal) && terminal.woken === undefined) {
    return { state: { ...state, terminals: state.terminals.filter((t) => t !== terminal), error: message }, effects: [{ type: 'dropTerminalFiles', terminalId: ptyId }] };
  }
  if (terminal) return none({ ...exit(state, ptyId).state, error: message });
  const worker = state.workers.find((s) => s.runId === ptyId);
  if (!worker || worker.status === 'empty') return none(state);
  if (worker.freeSession) { // the bar only: a session is the user's own, its task waits for nothing; the session its open appended goes (#283)
    const exited = exit(state, ptyId).state;
    const owner = taskOfWorker(exited, worker);
    return none({ ...(owner ? forgetFailedFreeRun(exited, owner, worker) : forgetFailedLocal(exited, worker)), error: message });
  }
  const freed = exit(state, ptyId).state;
  const found = taskOfWorker(freed, worker); // the task as exit left it (worker already dropped): one source, never two
  const forgotten = found ? forgetFailedSession(freed, found, worker) : freed;
  const task = found && taskOfWorker(forgotten, worker);
  const kept = task ? withError(forgotten, task, SPAWN_FAILED + message) : forgotten;
  return none({ ...kept, error: message });
}

// The end of the command (a Stop after hive_done): the transition `end` fires is taken (#134), or the one a handoff waited on. The worker goes
// on in place with the destination's prompt when it can, otherwise the session dies and the task waits for a worker; a delete-activity stage
// it entered with no `after` pending cleans it at once, after the kill (#284).
function finish(state: State, ptyId: string, end: EndOf = { trigger: 'done' }): Reduced {
  const worker = state.workers.find((s) => s.runId === ptyId);
  const task = worker && taskOfWorker(state, worker);
  if (!worker || !task) return exit(state, ptyId);
  const live = activityOf(state, taskId(task));
  const pending = transitionByKey(state.transitions, live?.handoffPending); // #692, #134: the transition the handoff waited on, with its feedback
  const dropped = dropWorker(state, task);
  const { state: advanced, moved, next, effects: finished, transition, handover } = pending ? take(withoutPending(dropped, task), task, pending, pendingEnd(live, end)) : advance(dropped, task, end);
  const freed: State = { ...advanced, workers: releaseWorker(state.workers, worker) }; // as if the worker were free: what fill would see
  if (next && transition && keepsRun(state, task, transition, next) && canContinue(freed, worker, moved, next)) {
    return continueInPlace(freed, worker, ptyId, moved, next, finished, handover?.prompt, next.name === task.stage);
  }
  // the run ends here (a continuation is the same run, #248); then the due deletions, this task's included (#284)
  const ended = runActions(releaseRun(freed, worker, Date.now()), [{ type: 'kill', slug: slugOf(state, taskId(task)), ptyId }, ...finished]);
  return continueIntoHeld(ended, worker, moved, next); // #727, #877: into a commands or evaluate stage under the continuation's gate
}

// A Stop after hive_done (#268, #692, #134): its verdict when it gave one, else done. An approval stage waits for the user on every end, a
// routed verdict included (#693), unless what just ended is the handoff a transition asked for; then the handoff the destination asks for comes first.
// #861: a run whose stage was deleted under it asks for no approval, handoff or checkpoint: finish's advance halts the task with STAGE_GONE
function endStage(state: State, ptyId: string, task: Task | undefined): Reduced {
  if (!task) return finish(state, ptyId);
  if (activityOf(state, taskId(task))?.stageGone !== undefined) return finish(state, ptyId);
  return capturedFirst(state, task, stageEnd(state, ptyId, task)); // #619: whatever the end emits, the checkpoint that ended is captured first
}

function stageEnd(state: State, ptyId: string, task: Task): Reduced {
  const verdict = state.workers.find((s) => s.runId === ptyId)?.verdict;
  const end: EndOf = verdict === undefined ? { trigger: 'done' } : { trigger: 'verdict', verdict };
  const asked = activityOf(state, taskId(task))?.handoffPending !== undefined;
  if (!asked && stageOf(state.stages, task.stage)?.approval) return awaitApproval(state, ptyId, task, verdict); // #693: approving fires the verdict's
  const fired = asked ? undefined : exitOf(state, task.stage, end.trigger, end.verdict); // not `exit`: runs.ts's exit is in scope here
  return needsHandoff(state, task, fired) ? askHandoff(state, task, fired, ptyId) : finish(state, ptyId, end);
}

// The deleteActivity effect ended well: the task advances as after a prompt, minus what the scope removed (#236). A later continue stage's spawn
// recreates a removed worktree itself, through ensureWorktree, the same way any spawn does; without the session id (#208) or with the sessions dropped it starts a new one.
// The next stage may be a due delete-activity stage too: it starts here (#284).
function activityDeleted(state: State, activityId: string): Reduced {
  const activity = beingDeleted(state, activityId);
  const task = activity && taskOfActivity(state, activity.id);
  if (!activity || !task) return none(state);
  if (task.ending !== undefined) { // #1393: the end's own deletion, not a stage's: its source actions next, no transition taken again
    const out = atEnd(clearedError(deleteWork(state, task, activity), task), task, task.ending);
    return runActions(out.state, out.effects);
  }
  // #1429: a save that moved the task dropped its ending, not the mark of that end: left on, nothing could move the task again
  const here = withoutLeaving(task);
  const deleted = deleteWork(withTask(state, here), here, activity);
  // #1393: put in another stage while git ran (a save that moved it): that stage did not end
  if (stageOf(state.stages, here.stage)?.action !== 'deleteActivity') return none(deleted);
  const { state: advanced, effects } = advance(deleted, here, { trigger: 'done' });
  return runActions(advanced, effects);
}

// git refused (a dirty worktree, an unmerged branch): the task carries git's words and the bar shows them; the next manual start tries
// again. No automatic retry: every poll would fail the same way.
function deleteActivityFailed(state: State, activityId: string, message: string): Reduced {
  const activity = beingDeleted(state, activityId);
  const task = activity && taskOfActivity(state, activity.id);
  if (!activity || !task) return none(state);
  const { deleting: _deleting, ...rest } = activity;
  const kept = withTask(state, withoutLeaving(task)); // #1429: an end git refused failed: with the mark, every boot would try it again
  return none({ ...withActivity(kept, { ...rest, error: message }), error: message });
}

// The source refused the stage's action (#286), a delete without admin rights or a close on a draft: the task carries the adapter's words,
// out of the fill until a manual start. Only a refused leaving action drops the leaving mark (#515): a refused close ahead of an archive
// leaves the archive in flight, and its closeTask must still find the task leaving.
function sourceActionFailed(state: State, id: string, message: string, leaving: boolean): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  if (!task) return none(state);
  const { leaving: _leaving, ...rest } = task;
  return none(withError(withTask(state, leaving ? rest : task), task, message));
}

// The main window's power toggle (#233): arming stamps when, so a worker already waiting gets the whole window; arming again keeps the first stamp.
function setShutdown(state: State, armed: boolean): State {
  const { shutdown: _shutdown, ...off } = state;
  return armed ? { ...state, shutdown: state.shutdown ?? { armedAt: new Date().toISOString() } } : off;
}

// The footer's keep awake (#226): the server's holder follows this flag after every reduction
function setKeepAwake(state: State, on: boolean): State {
  const { keepAwake: _keepAwake, ...off } = state;
  return on ? { ...state, keepAwake: true } : off;
}

// Shut down when done (#233), after every reduction while armed: a worker waiting for the user past its window is closed as by Stop (#283)
// (the kill; the worker frees on the exit), and once no worker is occupied the mode ends with the shutdown effect, emitted once.
// Tasks in flight with no worker (budget, cap) hold nothing: nothing runs, so nothing would finish. A commands or evaluate run in flight, or a wait
// whose ci is still pending (#1230), holds it: it finishes on its own, and a Hive off meanwhile would cut it short (#515). A wait on a person
// (approval, reviews, merge) holds nothing: it ends only when they act, so it would never come, and it goes on after the boot. A running or sleeping experiment holds it too
// (#1145): its runs work in daemons of their own, with no worker here, and a sleep is the middle of a round.
function drainForShutdown(reduced: Reduced, now: number): Reduced {
  if (!reduced.state.shutdown) return reduced;
  const due = reduced.state.workers.filter((s) => (closesAt(s, reduced.state) ?? Number.POSITIVE_INFINITY) <= now);
  const closed = due.reduce<Reduced>((r, worker) => {
    if (!worker.runId) return r;
    const next = stop(r.state, worker.runId, undefined, 'idle'); // #672: its exit records an idle sleep
    return { state: next.state, effects: [...r.effects, ...next.effects] };
  }, reduced);
  if (occupiedCount(closed.state.workers) > 0 || closed.state.activities.some((a) => holdsDrain(a, closed.state.stages)) || closed.state.benchmark.experiments.some(isLocked)) return closed;
  const { shutdown: _shutdown, keepAwake: _keepAwake, ...off } = closed.state; // #226: keep awake ends with the shutdown it was waiting for
  return { state: off, effects: [...closed.effects, { type: 'shutdown' }] };
}

// A leaving task whose source action succeeded (#286), a local goal whose decomposition is on GitHub (#865), or any task whose leaving
// action the source confirmed (#856); the user's own delete is taskDeleted (#1392): the
// task goes, every session on it with it (the stage run, every session and its terminals, #164, #283); the worktree stays on disk (#182).
function closeTask(state: State, id: string, confirmed: boolean): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  // deleting: the removal's answer must still find the task (#182), confirmed or not; canRemoveCreated already refuses a deleting local task
  if (!task || activityOf(state, id)?.deleting) return none(state);
  // #856: the source confirmed a leaving action, so the item is gone there whatever mark the task lost meanwhile (#802 lost its leaving one)
  if (!confirmed && !(task.outOfListing !== undefined || task.leaving || canRemoveCreated(task, state) || isWrittenGoal(state, task))) return none(state);
  const arrow = transitionByKey(state.transitions, task.ending); // #494, #1393: held at the end, its clearSession stage kept the session for a refusal
  const cleared = arrow === undefined ? none(state) : clearedRun(state, task, arrow);
  const dropped = dropTask(cleared.state, task);
  return { state: dropped.state, effects: [...dropped.effects, ...cleared.effects] };
}

// #865: a local goal whose tree is on GitHub closes while its approval still holds the run: the decomposition route ends the stage with it.
// #783: never one whose tree went to the hive, which stays the root of its own tree (decision 13)
const isWrittenGoal = (state: State, task: Task): boolean => {
  const result = resultOf(state, taskId(task));
  return task.created === true && activityOf(state, taskId(task))?.approval !== undefined && decompositionWritten(result) && decompositionTarget(result) !== HIVE_SOURCE;
};

// A step of a decomposition's write (#865), keyed by task: after a restart a task awaiting approval may hold no worker
function decompositionIssue(state: State, { taskId: id, id: key, value }: Extract<HiveEvent, { type: 'decompositionIssue' }>): State {
  const task = state.tasks.find((c) => taskId(c) === id);
  return task ? withDecompositionIssue(state, task, key, value) : state;
}

// #1240: the PR a decomposition's write opened, on the task's record like one its session reported
function withDecompositionPr(state: State, { taskId: id, url }: Extract<HiveEvent, { type: 'decompositionPr' }>): State {
  const task = state.tasks.find((c) => taskId(c) === id);
  return task ? withPr(state, task, url) : state;
}

// #783: the target of a decomposition's first press, keyed by task as decompositionIssue is
function decompositionTargetSet(state: State, { taskId: id, target }: Extract<HiveEvent, { type: 'decompositionTarget' }>): State {
  const task = state.tasks.find((c) => taskId(c) === id);
  return task ? withResult(state, task, { [TARGET_KEY]: target }) : state;
}

// The task leaves the state with every run on it: its workers freed and killed, its terminals closed and forgotten, live or asleep (#696).
function dropTask(state: State, task: Task): Reduced {
  const held = workersOf(state, task);
  const closed = closeTerminals(state, task);
  const kills: Effect[] = held.flatMap((s) => (s.runId ? [{ type: 'kill' as const, slug: slugOf(state, taskId(task)), ptyId: s.runId }] : []));
  return {
    state: { ...closed.state, tasks: closeRefsTo(closed.state.tasks.filter((c) => c !== task), task), workers: held.reduce(releaseWorker, closed.state.workers) }, // #56: its relations stay, closed
    effects: [...kills, ...closed.effects],
  };
}

// The server saw the worktree gone from disk and the Hive did not remove it (#208): a stopped task is only marked, which hides its session
// button and keeps a worktree session from opening there; the path, the branch and the sessions stay until the user resolves it (a later
// issue). The next SessionStart or worktreeReady writes the path again and drops the mark. A running task keeps it: its worker is inside.
function worktreeGone(state: State, id: string): Reduced {
  const activity = state.activities.find((a) => a.id === id);
  if (!activity || activity.workerId !== undefined || activity.worktree === undefined || activity.worktreeGone) return none(state);
  return none(withActivity(state, { ...activity, worktreeGone: true }));
}

// The delete-activity route is about to run git (#182, #573): the stage's mark, so the fill, a manual start and a delete-activity stage leave
// the task alone until the answer, and its terminals closed. Only a task canDeleteActivity allows: the route checked it, a race lands here as a no-op.
function deletingActivity(state: State, id: string): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  if (!task || !canDeleteActivity(task, state)) return none(state);
  const born = ensureActivity(state, task); // a delete-activity stage's click on a task with nothing to delete still needs the mark's activity (#629)
  if (!born) return none(state);
  const closed = closeTerminals(born.state, task);
  const activity = activityOf(closed.state, id) ?? born.activity; // #755: as closeTerminals left it, its commands stage stopped
  return { state: withActivity(closed.state, { ...activity, deleting: true }), effects: closed.effects };
}

// git removed it (#182): the task forgets what the scope removed (#236), as the delete-activity stage's `activityDeleted` does; the next spawn
// recreates the worktree at the same path (ensureWorktree). In a delete-activity stage the button did the stage's job, so the task
// goes through `activityDeleted` itself and advances (#210), minus the error an earlier refusal left: isIdle would hold it in the next stage.
// onStart is never written: the task sat in the stage only for one git call. Elsewhere it stays in its stage, its error and stopped mark kept.
function activityRemoved(state: State, id: string): Reduced {
  const activity = deletingOf(state, id);
  const task = state.tasks.find((c) => taskId(c) === id);
  if (!activity || !task) return none(state);
  if (stageOf(state.stages, task.stage)?.action === 'deleteActivity') {
    const { error: _error, ...cleared } = activity; // the error goes, so the next stage does not hold the task
    return activityDeleted(withActivity(state, cleared), activity.id);
  }
  return none(deleteWork(state, task, activity));
}

// excluir tarefa… (#542, #1392) is about to run git on a task's worktree: the mark holds the fill, a start and an open off until the answer,
// and its terminals are closed first (#573). The scope never blocks it: the worktree and its branch always go.
function deletingTask(state: State, id: string): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  const activity = activityOf(state, id);
  if (!task || activity?.worktree === undefined || activity.local || taskRemovalBlocker(task, state) !== undefined) return none(state);
  const closed = closeTerminals(state, task);
  return { state: withActivity(closed.state, { ...(activityOf(closed.state, id) ?? activity), deleting: true }), effects: closed.effects }; // #755: as closeTerminals left it
}

// The delete's end (#542, #1392), in one reduction, so no fill between git and the close can hand the task a worker again. A worktree of its
// own needs deletingTask's mark: git already ran under it, so nothing that arrived meanwhile keeps the task. With none, or in the user's own
// checkout, no git ran and nothing was marked: the shared check answers here.
function taskDeleted(state: State, { taskId: id, keepOut }: Extract<HiveEvent, { type: 'taskDeleted' }>): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  if (!task) return none(state);
  const activity = activityOf(state, id);
  const hasOwnWorktree = activity?.worktree !== undefined && !activity.local;
  if (hasOwnWorktree ? !activity.deleting : taskRemovalBlocker(task, state) !== undefined) return none(state);
  const dropped = dropTask(state, task);
  return keepOut ? { ...dropped, state: withKeptOut(dropped.state, task, state.tasks) } : dropped;
}

// A session's stop frees its worker only on the exit, which fills (#283); a commands run's stop frees it here with no exit to follow, so it
// fills now or the worker idles until the next event (#727)
function stopped(state: State, { ptyId, close, cause, block }: Extract<HiveEvent, { type: 'stop' }>): Reduced {
  const halted = stop(state, ptyId, close, cause, block);
  return state.activities.some((a) => a.commands?.ptyId === ptyId) ? fill(halted) : halted;
}

// git refused or failed: only the mark goes. Nothing was confirmed gone, so nothing is forgotten.
function activityKept(state: State, id: string): Reduced {
  const activity = deletingOf(state, id);
  return activity ? none(unmarked(state, activity)) : none(state);
}

function describeTool(p: HookPayload): string {
  const input = (p.tool_input ?? {}) as Record<string, unknown>;
  const detail = String(input.command ?? input.file_path ?? input.pattern ?? '').slice(0, 60);
  const name = p.tool_name ?? 'tool';
  return detail ? `${name}: ${detail}` : name;
}

// The waits a tool's end answers (#874): an approval and an elicitation. agent_needs_input is no tool's, so another tool ending leaves it open
const TOOL_WAITS: readonly string[] = ['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog'];

// #874: an approved tool's PostToolUse, or an answered elicitation's, ends the wait its prompt opened (Copilot's approval and ask_user fire
// nothing else). Of the worker's own question (ask), only the question form's end is the answer (#1284); a turn's end (turn) no tool answers, and a subagent's tool never
// answers the worker's prompt. The PR safety net under hive_pr runs on the same payload either way
function toolDone(state: State, ptyId: string, worker: Worker, p: HookPayload, gitlabHosts: readonly string[]): Reduced {
  const wait = worker.status === 'waiting' && worker.lastEvent?.kind === 'waiting' ? worker.lastEvent.detail : undefined;
  const answered = answersForm(worker, p) || (wait !== undefined && TOOL_WAITS.includes(wait) && !isChildSession(worker, p)); // #1284: the question form's end too
  const moved = answered ? patch(state, ptyId, { status: 'working', question: undefined, lastEvent: { kind: 'tool', detail: describeTool(p) }, ...movedOn(worker, 'tool') }).state : state;
  const prUrl = extractPrUrl(String((p.tool_input as { command?: unknown } | undefined)?.command ?? ''), p.tool_response, gitlabHosts);
  return prUrl ? markPr(moved, ptyId, prUrl) : none(moved);
}

// The worker's own work still in flight at a Stop (#367): background tasks and session crons wake it without the user. Anything but an
// array (an older Claude Code without the fields, a forged hook) counts as nothing, which keeps the plain turn end's wait.
const inFlight = (p: HookPayload): number =>
  (Array.isArray(p.background_tasks) ? p.background_tasks.length : 0) + (Array.isArray(p.session_crons) ? p.session_crons.length : 0);

// One sample per turn: the delta against the total seen at this worker's previous turn end. A smaller total means the
// transcript was replaced, so the whole new total counts. A delta of 0 adds nothing; pruning happens on insert.
// The task counts the same delta, and its session keeps the total a resume measures from (#248) and the /rename title the turn read (#489).
function recordUsage(state: State, worker: Worker, tokens: number, title?: string): State {
  const previous = worker.tokens ?? 0;
  const delta = tokens >= previous ? tokens - previous : tokens;
  const now = new Date();
  const workers = state.workers.map((s) => (s.runId === worker.runId ? { ...s, tokens } : s));
  const usage = delta > 0 ? pruneUsage([...state.usage, { at: now.toISOString(), tokens: delta }], now.getTime()) : state.usage;
  const task = taskOfWorker(state, worker);
  const counted = task ? withTurn(state, task, worker, tokens, delta, title) : withLocalTurn(state, worker, tokens, title);
  return { ...counted, workers, usage };
}

// A free session running a session whose worktree the Hive removed (#208): its cwd is the main repo, never the task's worktree.
const inMainRepo = (state: State, task: Task, worker: Worker): boolean => worker.freeSession === true && sessionsOf(state, taskId(task)).some((s) => s.id === worker.sessionId && s.repo === true);

// #927: a stage run that started with no id, for an agent that picks its own (Codex), takes its first SessionStart's onto its activity and into
// a session of the running stage, as occupy records the id the Hive chose. An activity that holds an id (Claude's, or a continue) keeps it
function firstSession(state: State, worker: Worker, id: string): State {
  const task = taskOfWorker(state, worker);
  const activity = activityOfWorker(state, worker);
  if (!task || !inFlow(task) || !activity || activity.sessionId !== undefined) return state;
  const launch = stageRunLaunch(stageOf(state.stages, task.stage), worker.launch); // #907: what a resume from the list must run as again
  return touchSession(withActivity(state, { ...activity, sessionId: id }), task, id, task.stage, worker.startedAt ?? new Date().toISOString(), ranAgent(worker), launch);
}

// #932: a free run that started with no id (a captured Codex) records its first SessionStart's where captureSession records Claude's, with its
// agent. The activity's own sessionId stays the stage run's: a free session never takes its place. #347: a resumed capture goes through
// resumedStart first, which releases it or places it with the activity holding the session
function firstFreeSession(state: State, worker: Worker, id: string, cwd?: unknown): State {
  const resumed = worker.resumed ? resumedStart(state, worker, id, cwd) : undefined;
  if (resumed !== undefined) return resumed;
  const activity = activityOfWorker(state, worker);
  return (activity && recordCapturedSession(state, activity, id, worker.startedAt ?? new Date().toISOString(), ranAgent(worker), worker.launch)) ?? state; // #257: its picks too
}

// #933, #875: a copy whose fork cannot keep the Hive's id (Codex, Copilot) opened under the placeholder, forkOf naming its source; the fork's
// first SessionStart names it, whatever hook came before. Codex's says source=fork, Copilot's resume (spike §3); the source's id (a prompt before
// /fork ran) and the placeholder are never the fork's, and renameSession drops forkOf, so a later resume's or subagent's changes nothing
const namedFork = (worker: Worker, p: HookPayload): p is HookPayload & { session_id: string } =>
  worker.forkOf !== undefined && (p.source === 'fork' || p.source === 'resume') && isUuid(p.session_id)
  && p.session_id !== worker.sessionId && p.session_id !== worker.forkOf;

// The first session id wins (#24): a subagent's or a teammate's SessionStart never replaces it. A /clear's does (#655; Copilot's says source=new, #875): it is the run's own new
// conversation, so the old one's entry takes the new id. A stage run with none takes the first it hears (#927), and so does a free run with none (#932).
// Only a uuid can replace or record one: it reaches --resume / codex resume, and SESSION_ID admits a leading '-'.
function namedSession(state: State, ptyId: string, worker: Worker, p: HookPayload): State {
  const id = p.session_id;
  if (namedFork(worker, p)) return renameSession(state, worker, p.session_id);
  if ((p.source === 'clear' || p.source === 'new') && worker.sessionId !== undefined && isUuid(id) && id !== worker.sessionId) return clearSession(state, worker, id); // #875: Copilot's says new; a run with no id yet takes its first below
  if (worker.sessionId === undefined && isUuid(id)) {
    const named = patch(state, ptyId, { sessionId: id }).state;
    return worker.freeSession === true ? firstFreeSession(named, worker, id, p.cwd) : firstSession(named, worker, id);
  }
  return patch(state, ptyId, { sessionId: worker.sessionId ?? (isSessionId(id) ? id : undefined) }).state;
}

// The worktree write below goes after the session's: inMainRepo reads the session the run now runs
function sessionStart(state: State, ptyId: string, worker: Worker, p: HookPayload, branch?: string): Reduced {
  const started = namedSession(state, ptyId, worker, p);
  const current = started.workers.find((s) => s.runId === ptyId); // inMainRepo reads the session it now runs
  if (!current) return none(started); // #347: a resumed capture of another folder was released: its cwd is no activity's to write
  const task = taskOfWorker(started, current);
  const activity = activityOfWorker(started, current);
  if (!task || !activity || inMainRepo(started, task, current)) return none(started); // the activity keeps no path: a repo session's cwd is the main repo (#208)
  const { worktreeGone: _gone, ...seen } = activity; // the path is written again: the mark goes (#208)
  return none(withActivity(started, { ...seen, worktree: p.cwd, branch }));
}

// A tool starts: the worker works. The question form (#1284) is the one tool that waits, and an open question outlives some others
function toolStarted(state: State, ptyId: string, worker: Worker, p: HookPayload): Reduced {
  if (p.form !== undefined) return patch(state, ptyId, { ...formOpened(worker, p.form), ...movedOn(worker, 'tool') });
  if (keepsQuestion(worker, p)) return none(state);
  return patch(state, ptyId, { status: 'working', question: undefined, lastEvent: { kind: 'tool', detail: describeTool(p) }, ...movedOn(worker, 'tool') }); // #799
}

function applyHook(initial: State, ptyId: string, p: HookPayload, gitlabHosts: readonly string[], branch?: string, tokens?: number, title?: string): Reduced {
  const worker = initial.workers.find((s) => s.runId === ptyId);
  if (!worker || worker.status === 'empty') return none(initial);
  // A Stop / StopFailure / SessionEnd from a subagent or teammate is not the worker's turn end: skip before the token sample lands (#24, #805)
  const turnEnd = p.hook_event_name === 'Stop' || p.hook_event_name === 'StopFailure' || p.hook_event_name === 'SessionEnd';
  if (turnEnd && isChildSession(worker, p)) return none(initial);
  const seen = patch(initial, ptyId, { seenAt: new Date().toISOString() }).state; // where boot closes the run (#248)
  const counted = tokens === undefined ? seen : recordUsage(seen, worker, tokens, title); // only the server sets tokens and title (turn ends)
  const state = settleWait(counted, ptyId, p.hook_event_name); // #805: a Stop ends a wait and its count, a prompt or a tool the wait only
  const task = taskOfWorker(state, worker);
  switch (p.hook_event_name) {
    case 'SessionStart': return sessionStart(state, ptyId, worker, p, branch);
    case 'UserPromptSubmit':
      return patch(state, ptyId, { status: 'working', question: undefined, lastEvent: { kind: 'prompt' }, ...movedOn(worker, 'prompt') }); // #799
    case 'PreToolUse': return toolStarted(state, ptyId, worker, p);
    case 'Notification': {
      const kind = String(p.notification_type ?? '');
      if (!WAITING_NOTIFICATIONS.includes(kind)) return none(state);
      if (worker.lastEvent?.kind === 'ask') return patch(state, ptyId, { status: 'waiting' }); // the worker's own question outranks the generic text
      return patch(state, ptyId, { status: 'waiting', question: String(p.message ?? kind), lastEvent: { kind: 'waiting', detail: kind } });
    }
    case 'PostToolUse': return toolDone(state, ptyId, worker, p, gitlabHosts); // #874; #1052: the glab mr create detection's hosts
    case 'Stop': { // the end of the command only after hive_done; otherwise the worker is idle and the worker waits, unless its own work will wake it
      if (worker.done) return fill(endStage(state, ptyId, task)); // an approval stage waits for the user (#268); a handoff the next stage needs comes first (#692)
      // after hive_ask the worker ends its turn to wait for the answer: the question and the ask stay until a prompt or a tool (#99), background work or not (#367)
      if (hasOpenQuestion(worker)) return patch(state, ptyId, { status: 'waiting', lastEvent: { kind: 'ask' } }); // #1284: a form still open here was refused or given up: a chat question from now on
      const pending = inFlight(p);
      // a subagent, a shell or a cron will wake the worker: not the user's turn, so green with the count; its next Stop decides again (#367)
      if (pending > 0) return patch(state, ptyId, { status: 'working', question: undefined, lastEvent: { kind: 'background', detail: String(pending) } });
      const placed = stopWithPlace(state, ptyId, worker); // #799: a kept notice goes out, or a stage run with a place in line holds its Stop
      if (placed !== undefined) return placed;
      return patch(state, ptyId, { status: 'waiting', question: undefined, lastEvent: { kind: 'turn' } });
    }
    case 'StopFailure': // #805: after hive_done the stage already reported done, so the failure is that run's Stop: its wait and count go, the
      // stage ends (or awaits approval, or asks its handoff) and the fill runs, with no backoff and no error. Otherwise the rule decides; no
      // fill on a wait: the worker keeps its slot, and a stop frees it on the exit
      return worker.done ? fill(endStage(settleWait(state, ptyId, 'Stop'), ptyId, task)) : stopFailure(state, ptyId, worker, p, Date.now());
    case 'SessionEnd': return p.reason === 'clear' ? none(state) : ended(exit(state, ptyId)); // a /clear ends the conversation, not the process (#655)
    default: return none(state);
  }
}
