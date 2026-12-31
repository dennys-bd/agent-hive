import { randomUUID } from 'node:crypto';
import { AGENTS, liveDefaultAgent } from './agents.js';
import { withoutHold } from './approval.js';
import { withLaunch } from './launch-pick.js';
import { pendingEnd, withoutPending } from './handoff.js';
import { activityOf, activityOfWorker, ensureLocal, localActivityId, recordTaskId, slugOf, taskOfActivity, taskOfWorker, withActivity, withLocalActivities, isPlainTerminal } from './activities.js';
import { forgetFailedSession, markFreeRun, runSessionId, sessionBaseline, touchFreeSession, forgetSession, withResult } from './record-kit.js';
import { canOpenSession, inAction, inFlow, sessionsOf, taskId, runningFirst, stageOf, continuable } from './tasks.js';
import { forgetTerminals, slept, terminalSlug } from './terminal-runs.js';
import { capturable, liveRuns, stageSession, startMode } from './task-runs.js';
import { clearedError, dropWorker, ensureActivity, releaseWorker, liveWorker, none, occupy, type Reduced, releaseRun, slugTaken, stoppedWork, takeWorker, withError } from './reducer-kit.js';
import { haltCommands } from './stage-commands.js';
import { advance, type EndOf, take } from './transit.js';
import { exitName, exitOf, transitionByKey } from './transitions.js';
import { uncollected } from './stage-ci.js';
import { bootedWait, haltWait, withoutPendingHandoff } from './stage-wait.js';
import { haltEvaluate } from './stage-evaluate.js';
import type { Activity, Task, CloseAction, Effect, HiveEvent, SleepCause, Terminal, Trigger, Worker, State } from './types.js';
import { openingSignal } from './signals.js';

// The rules of one flow to start and stop a task (#283), kept out of orchestrator.ts, which was over 800 lines. Pure: every function returns
// new objects.

// What a stage run's close leaves on its activity: with `stop`, stopped (#283). A run in a wait stage writes the handoff the wait's end asked for
// (#1191): ended without its hive_done, whatever the cause, the handoff goes and the wait starts over.
function closedWork(state: State, task: Task, ran: Activity, stop: boolean): Activity {
  const live = stageOf(state.stages, task.stage)?.action === 'wait' ? withoutPendingHandoff(ran) : ran;
  return stop ? stoppedWork(live) : live;
}

// Frees a live worker (#248): its time joins the task up to `end`; a stage run drops its hold on the activity and, with `stop`, leaves it
// stopped. A free session holds no activity field.
function closeRun(state: State, worker: Worker, end: number, stop: boolean): State {
  const released = releaseRun(state, worker, end);
  const workers = releaseWorker(state.workers, worker);
  const task = worker.freeSession ? undefined : taskOfWorker(released, worker);
  if (!task) return { ...released, workers };
  const freed = withoutHold(dropWorker(released, task), task); // no worker holds a Stop any more (#268)
  const live = activityOf(freed, taskId(task));
  return { ...(live ? withActivity(freed, closedWork(freed, task, live, stop)) : freed), workers };
}

// #1196: a blocked stop's activity names the session it stopped, for the stage's next run to resume; written here and not on the exit, which a
// Quit ignores. A wait's handoff run leaves none (#1191: the wait starts over), nor does a run that never learned its id (Codex before its first
// SessionStart)
function blockedWork(state: State, task: Task, worker: Worker, live: Activity): Activity {
  const id = stageOf(state.stages, task.stage)?.action === 'wait' ? undefined : runSessionId(state, worker);
  return id === undefined ? live : { ...live, blockedSession: id };
}

/** The only way a user ends a run (#283), and hive_stop (#314). The process is killed and the worker frees on the exit that follows, as today. A
 * stage run leaves its task stopped at once, so no fill picks it up between the kill and the exit; a free session only dies. With
 * `close` the task's item is closed after the kill, whatever the run; the source's own automation moves it. `cause` marks the worker so its
 * exit records why it slept (#672); a plain terminal sleeps instead (#696). With `block` (#294) the activity is not stopped: the relations
 * written before it gate the fill, and the activity names the session the next run resumes (#1196). Unknown worker: nothing. */
export function stop(state: State, ptyId: string, close?: CloseAction, cause?: SleepCause, block?: true): Reduced {
  const staged = state.activities.find((a) => a.commands?.ptyId === ptyId);
  if (staged) return haltCommands(state, staged.id); // #755: a commands stage's pty: killed, no verdict; a cause or a close means nothing to it
  const terminal = state.terminals.find((t) => t.terminalId === ptyId && t.asleep === undefined);
  // #696: a plain terminal sleeps, its cwd read first; a command's run (#300) ends, and leaves on its exit
  if (terminal) return { state, effects: [isPlainTerminal(terminal) ? { type: 'readCwd', terminalId: ptyId } : { type: 'kill', slug: terminalSlug(state, terminal), ptyId }] };
  const worker = liveWorker(state, ptyId);
  if (!worker) return none(state);
  // #696: a captured session's claude runs in a terminal's pty: killed by its run's MCP config path, the terminal stays; no sleep cause, it has no tab
  if (worker.terminalId !== undefined) return { state, effects: [{ type: 'killCaptured', ptyId }] };
  // #672: why it ends; #294: a blocked stop, so its exit leaves the activity to the blockers' gate
  const flags: Partial<Worker> = { ...(cause === undefined ? {} : { ending: cause }), ...(block ? { blocked: true as const } : {}) };
  const marked: State = Object.keys(flags).length === 0 ? state : { ...state, workers: state.workers.map((s) => (s === worker ? { ...s, ...flags } : s)) };
  const task = taskOfWorker(marked, worker);
  const kill: Effect = { type: 'kill', slug: task ? slugOf(marked, taskId(task)) : '', ptyId };
  const closing: Effect[] = task && close ? [{ type: 'sourceAction', itemId: task.item.itemId, taskId: taskId(task), action: close }] : [];
  if (!task || worker.freeSession) return { state: marked, effects: [kill, ...closing] };
  const live = activityOf(marked, taskId(task));
  if (!live) return { state: marked, effects: [kill, ...closing] }; // a stage run always has its activity (#629)
  if (worker.status === 'approval') { // a held Stop (#268): answered with no decision first; the stage reached hive_done, so the task is not stopped
    return { state: withoutHold(marked, task), effects: [{ type: 'release', ptyId }, kill, ...closing] };
  }
  return { state: withActivity(marked, block ? blockedWork(marked, task, worker, live) : stoppedWork(live)), effects: [kill, ...closing] };
}

/** A run ended without a Stop that finished its stage (a kill, a closed tab, a crash): the worker frees and the run's time joins the task up to
 * `end`. A stage run that had not reached hive_done leaves its task stopped (#283): no more self-restart under green. While a Quit is under
 * way every exit is ignored, so its kills leave the state as the next boot must read it. */
export function exit(state: State, ptyId: string, end = Date.now()): Reduced {
  if (state.cleanStop) return none(state);
  const terminal = state.terminals.find((t) => t.terminalId === ptyId);
  if (terminal !== undefined && !isPlainTerminal(terminal)) return none({ ...state, terminals: state.terminals.filter((t) => t !== terminal) }); // a command's or a typed line's run holds nothing else (#283, #972)
  if (terminal) return none(terminal.asleep ? state : slept(state, terminal)); // #696: its shell ended by itself: it sleeps on the cwd it held
  const worker = liveWorker(state, ptyId);
  return worker ? none(closeRun(state, worker, end, !worker.done && !worker.blocked)) : none(state);
}

/** The server's close(), before its kills (#283): every stop path, POST /stop, SIGTERM and SIGINT alike. */
export const quit = (state: State): Reduced => none({ ...state, cleanStop: true });

/** The crash popup closed (#283). */
export function dismissCrash(state: State): Reduced {
  const { crash: _crash, ...rest } = state;
  return none(rest);
}

const holding = (s: Worker): boolean => s.status === 'approval'; // a Stop held for approval (#268): its stage reached hive_done
// A leaving write in flight when the Hive died never answers (#286): the task carries this until the user starts it again or closes it.
const LEAVING_LOST = 'a ação na source não terminou';

// Neither deleting nor a setup survives a boot (#351, #629); a commands stage died with the Hive, its pty with it: stopped, with no verdict (#755),
// and so did an evaluation's headless runs (#877). A wait's CI holds no process: it is kept, its log fetch dropped, and the next tick reads on (#834); one no wait holds goes (#1191)
const bootedWork = ({ deleting: _deleting, setup: _setup, commands, ci, evaluate, ...activity }: Activity): Activity => {
  const kept: Activity = ci === undefined || activity.wait === undefined ? activity : { ...activity, ci: uncollected(ci) };
  return commands === undefined && evaluate === undefined ? kept : stoppedWork(kept);
};

/**
 * Every run died with the Hive. Each worker closes at its last hook (#248), every plain terminal sleeps and a command's run goes (#696), and a restart never shuts the computer down (#233).
 * - After a Quit (cleanStop) a stage run's task keeps its activity, not stopped, so yellow resumes it (#224, #727).
 * - After a crash each task a stage run held is stopped and listed in `crash`, which the source shows until the user closes it (#283).
 * - Every boot opens on signals.onOpen (#727): yellow, green, or the saved signal under last; a saved red always opens red.
 * - A workerId with no occupied worker behind it is cleared, and a delete activity in flight never answers: its mark drops, as a worktree setup's does (#351). A source action in flight
 *   never answers either (#286): the leaving mark drops and the task says so.
 * - A task whose Stop was held for approval (#268) is neither stopped nor listed: it still awaits the user.
 */
export function boot(state: State): Reduced {
  const { shutdown: _shutdown, keepAwake: _keepAwake, cleanStop, ...rest } = state; // #226: a Mac that never sleeps without the user knowing is the worst case
  const occupied = state.workers.filter((s) => s.status !== 'empty' && s.runId !== undefined);
  const crashed = cleanStop ? [] : occupied.filter((s) => !holding(s)).flatMap((s) => {
    const task = s.freeSession ? undefined : taskOfWorker(state, s);
    return task ? [taskId(task)] : [];
  });
  const terminals = state.terminals.flatMap((t): Terminal[] => (isPlainTerminal(t) ? [{ ...t, asleep: true }] : [])); // #696: kept, with no pty
  const start: State = { ...rest, signal: openingSignal(state.signal, state.signals.onOpen), terminals }; // #727
  // #1314: a run the Quit found before its first hook (its distro's Node was on its way) has no transcript, so the stage never continues it
  const unopened = cleanStop ? occupied.filter((s) => !s.freeSession && s.seenAt === undefined && activityOfWorker(state, s)?.blockedSession === undefined) : []; // a blocked one ran: hive_stop came from it (#1196)
  const opened = unopened.reduce((acc, worker) => { const task = taskOfWorker(acc, worker); return task ? forgetFailedSession(acc, task, worker) : acc; }, start);
  const closed = occupied.reduce((acc, worker) => closeRun(acc, worker, Date.parse(worker.seenAt ?? worker.startedAt ?? ''), !cleanStop && !holding(worker)), opened);
  const held = new Set(closed.workers.flatMap((s) => (s.status !== 'empty' ? [s.id] : [])));
  const tasks = closed.tasks.map(({ leaving: _leaving, ...c }) => c);
  const activities = closed.activities.map(bootedWork).map((a) => (a.workerId !== undefined && !held.has(a.workerId) ? { ...a, workerId: undefined } : a)).map((a) => bootedWait(closed, a)); // #1191
  const unheld: State = { ...closed, tasks, activities, ...(crashed.length > 0 ? { crash: { at: new Date().toISOString(), tasks: crashed } } : {}) };
  const lost = closed.tasks.filter((c) => c.leaving).reduce((acc, c) => withError(acc, c, LEAVING_LOST), unheld);
  return none(withLocalActivities(lost));
}

// What a run by hand shares with start (#283): the task's last failure is cleared and it tries again; the slug refusal comes before any worker.
function runByHand(state: State, task: Task, run: 'stage' | 'continue'): Reduced {
  const stage = stageOf(state.stages, task.stage);
  if (!stage) return none(state);
  const retried = clearedError(state, task);
  const taken = slugTaken(retried, task);
  if (taken) return none(taken);
  const { state: opened, index } = takeWorker(retried);
  return occupy(opened, index, task, stage, 'manualStart', run, run === 'continue' ? 'continue' : undefined);
}

/** Continue (#283): the stage's latest session resumed with the continue prompt, whatever the stage's session policy, past the signal, the
 * cap and the budget like a start. Only while startMode offers it, and never while a live run holds that session (`live`): a second process
 * would open the same transcript, so the UI focuses that run instead. */
// `continue` is a reserved word, so the reducer is named continueStage (#570)
export function continueStage(state: State, itemId: string): Reduced {
  const task = state.tasks.find((c) => taskId(c) === itemId);
  const mode = task && startMode(task, state);
  const session = task && inFlow(task) && typeof mode === 'object' && mode.continue && mode.live === undefined ? stageSession(task, state, task.stage) : undefined; // #812: none after a free run
  const born = task && session && ensureActivity(state, task); // a deleted activity's session resumes in a new one
  if (!task || !session || !born) return none(state);
  return runByHand(withActivity(born.state, { ...born.activity, sessionId: session.id }), task, 'continue');
}

const unmarked = ({ deleting: _deleting, ...activity }: Activity): Activity => activity;
const unqueued = ({ handover: _handover, handoffPending: _handoffPending, handoffFeedback: _handoffFeedback, blockedSession: _blocked, ...activity }: Activity): Activity => activity;

/** Restart (#283): the stage's prompt in a new session, once the server brought the worktree back to the stage's starting commit; `branch` is
 * the new branch it checked out when the old one was published. Only while startMode offers it. */
export function restart(state: State, itemId: string, branch?: string): Reduced {
  const task = state.tasks.find((c) => taskId(c) === itemId);
  const found = activityOf(state, itemId);
  const activity = found?.deleting ? unmarked(found) : found; // the mark `restarting` set goes with the restart, run or ignored (#283)
  const base = activity && activity !== found ? withActivity(state, activity) : state;
  const mode = task && startMode(task, base);
  if (!task || typeof mode !== 'object' || !mode.restart) return none(base);
  // A restart runs the stage afresh: queued feedback answered the run it throws away (#268), its stage end asks for the handoff again (#692);
  // a blocked session is not resumed (#1196); the new branch lives on the activity (#629)
  const fresh = activity && { ...unqueued(activity), ...(branch === undefined ? {} : { branch }) };
  return runByHand(fresh ? withActivity(base, fresh) : base, task, 'stage');
}

/** Restart's git is about to run (#283): the task is marked deleting, the way the delete-activity route marks it, so a start, a continue, a
 * session or the fill cannot land on the worktree the git resets. Only while Restart is offered and no session or terminal runs on the task. The
 * restart that follows drops the mark; a git failure drops it through activityKept. */
export function restarting(state: State, itemId: string): Reduced {
  const task = state.tasks.find((c) => taskId(c) === itemId);
  const mode = task && startMode(task, state);
  const activity = task && activityOf(state, itemId);
  if (!task || !activity || typeof mode !== 'object' || !mode.restart || liveRuns(task, state).length > 0) return none(state);
  return none(withActivity(state, { ...activity, deleting: true }));
}

/** #619: a stage's end captures the checkpoint that ended before anything the end emits: the server runs a batch's effects in order, so the capture
 * reads the worktree before a continue answers the Stop. The activity as it stood before the end, its stageStart still the checkpoint's. An
 * activity capturable refuses leaves the reduction as it was. */
export function capturedFirst(before: State, task: Task, reduced: Reduced): Reduced {
  const activity = activityOf(before, taskId(task));
  if (!inFlow(task) || !capturable(activity)) return reduced; // #566: a task outside the flow ends no stage
  return { state: reduced.state, effects: [{ type: 'captureCheckpoint', activity, task, stage: task.stage, ended: 'done' }, ...reduced.effects] };
}

/** The server captured a restore point (#619): appended in capture order; an n the activity already lists, or an activity gone, changes nothing. */
export function checkpointCaptured(state: State, { activityId, checkpoint }: Extract<HiveEvent, { type: 'checkpointCaptured' }>): Reduced {
  const activity = state.activities.find((a) => a.id === activityId);
  if (!activity || activity.checkpoints?.some((a) => a.n === checkpoint.n)) return none(state);
  return none(withActivity(state, { ...activity, checkpoints: [...(activity.checkpoints ?? []), checkpoint] }));
}

/** A restore's git is about to run (#619): the task is marked deleting, as restarting marks it, so nothing starts on the worktree meanwhile. In
 * any stage, with or without a recorded start; only while no run of any kind (stage run, session, terminal, command) holds the task and no other
 * git job, setup or stage action does. restored or restoreFailed drops the mark. */
export function restoring(state: State, itemId: string): Reduced {
  const task = state.tasks.find((c) => taskId(c) === itemId);
  const activity = activityOf(state, itemId);
  if (!task || !activity || activity.deleting || activity.setup || inAction(activity) || liveRuns(task, state).length > 0) return none(state);
  return none(withActivity(state, { ...activity, deleting: true }));
}

/** The restore's git ended well (#619): the mark goes and a new -r<n> is recorded as Restart records it; the stage, the column, stageStart and the
 * stopped mark stay as they are, and nothing starts. */
export function restored(state: State, { itemId, branch }: Extract<HiveEvent, { type: 'restored' }>): Reduced {
  const found = activityOf(state, itemId);
  if (!found?.deleting) return none(state);
  return none(withActivity(state, { ...unmarked(found), ...(branch === undefined ? {} : { branch }) }));
}

/** The restore's git failed (#619): only the mark goes. */
export function restoreFailed(state: State, itemId: string): Reduced {
  const found = activityOf(state, itemId);
  return found?.deleting ? none(withActivity(state, unmarked(found))) : none(state);
}

// The stage that ended where `stage` starts (#580): the latest-used session's last stage other than `stage`, walking back by last use while a
// session ran only `stage`. A tie keeps the later-listed session first. Undefined when the task ran no other stage. Read at every stage run's
// start, a restart's too, so a restart keeps the label and clearing a session later never changes it. Every record of the task counts (#629).
function previousStage(state: State, task: Task, stage: string): string | undefined {
  const byUse = [...sessionsOf(state, taskId(task))].reverse().sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  return byUse.map((s) => [...s.stages].reverse().find((name) => name !== stage)).find((name) => name !== undefined);
}

/** The server read HEAD as a stage run started (#283): kept on the activity while its task is still in that stage, with the stage that ended
 * there (#580); a task that moved on, or an activity gone meanwhile, ignores it (#629). */
export function stageStarted(state: State, { activityId, stage, commit }: Extract<HiveEvent, { type: 'stageStarted' }>): Reduced {
  const activity = state.activities.find((a) => a.id === activityId);
  const task = activity && taskOfActivity(state, activityId);
  if (!activity || task?.stage !== stage) return none(state);
  const after = previousStage(state, task, stage);
  return none(withActivity(state, { ...activity, stageStart: { stage, commit, ...(after === undefined ? {} : { after }) } }));
}

/** A session's limpar in the panel (#304): that one session is forgotten, and the activity's sessionId with it when it is that one. The stages it ran read
 * as not run again only when no other session lists them, which sessionsOf gives. A session continuable does not offer (unknown, or held by a
 * live run) and an unknown task: the same state. */
export function clearSessions(state: State, { activityId, sessionId }: Extract<HiveEvent, { type: 'clearSessions' }>): Reduced {
  const id = recordTaskId(state, activityId); // a record id: a deleted activity's kept session clears too (#629)
  const task = state.tasks.find((c) => taskId(c) === id);
  if (!task || !continuable(task, state).some((s) => s.id === sessionId)) return none(state);
  return none(forgetSession(state, task, sessionId));
}

// Every run opened on a task puts it on top of its stage, last among the live tasks, as a stage start does (#117, #356). A task already
// there keeps the same tasks array.
const onTop = ({ state, effects }: Reduced, id: string): Reduced => ({ state: { ...state, tasks: runningFirst(state.tasks, id, state) }, effects });

// What a terminal runs (#300, #972): a command's name or a typed line, and neither key on a plain one
const runKeys = (command?: string, line?: string): Pick<Terminal, 'command' | 'line'> => ({ ...(command === undefined ? {} : { command }), ...(line === undefined ? {} : { line }) });

/** The terminal panel's + (#292): a terminal of a workspace's local activity in its main checkout, with no task, no worker and no cap, like a
 * task's terminal (#283). An unknown workspace opens nothing. No task, so nothing moves to the top of a stage (#356). */
export function openLocalTerminal(state: State, { workspace, cwd, command, line }: Extract<HiveEvent, { type: 'openLocalTerminal' }>): Reduced {
  if (!state.workspaces.includes(workspace)) return none(state);
  const terminal: Terminal = { terminalId: randomUUID(), activityId: localActivityId(workspace), startedAt: new Date().toISOString(), cwd, ...runKeys(command, line) }; // #696: the checkout
  const local = ensureLocal(state, workspace);
  const activity = local.activities.find((a) => a.id === terminal.activityId);
  if (!activity) return none(state);
  return { state: { ...local, terminals: [...local.terminals, terminal] }, effects: [{ type: 'spawnTerminal', terminal, activity }] };
}

/** A terminal on a task (#283, #570): no worker and no cap; the pool runs it in a pty (#251), so Stop, Quit, shutdown and closing the task end
 * it. Its own event, since a terminal is not a session. Only on a task canOpenSession allows, with its worktree on disk (#208); it puts the
 * task on top of its stage, as a start does (#356). With a command (#300) it keeps only the name: the pool looks the line up when it starts,
 * so a stale click never runs something else. It starts in the event's cwd, a folder of the worktree the files tree asked for (#818), else
 * the worktree. A refused open changes nothing. */
export function openTerminal(state: State, { activityId, command, line, cwd }: Extract<HiveEvent, { type: 'openTerminal' }>): Reduced {
  const id = recordTaskId(state, activityId);
  const task = state.tasks.find((c) => taskId(c) === id);
  const activity = activityOf(state, id); // a worktree on disk is a live activity's (#629)
  if (!task || !canOpenSession(task, activity) || activity?.worktree === undefined || activity.worktreeGone) return none(state);
  const terminal: Terminal = { terminalId: randomUUID(), activityId: activity.id, startedAt: new Date().toISOString(), cwd: cwd ?? activity.worktree, ...runKeys(command, line) }; // #696: it starts in the worktree
  return onTop({ state: { ...state, terminals: [...state.terminals, terminal] }, effects: [{ type: 'spawnTerminal', terminal, activity, task }] }, id);
}

/**
 * Abrir sessão (#283) on any task canOpenSession allows, and the sidebar's session (#208): the user's own session in a worker of its own appended
 * to state.workers (#459), a free session, outside the cap, past the signal and the budget, with the MCP on. The activity's workerId stays the stage
 * run's, so many sessions may hold one task. A resume must be one continuable offers: a `repo` one runs in the workspace's main repo and needs no
 * worktree (#208); anything else needs the task's worktree on disk (the route creates or recreates it first). It puts the task on top of its
 * stage, as a start does (#356); a refused open changes nothing. A terminal is openTerminal's (#570).
 */
export function openSession(state: State, { activityId, continueId, prompt, agent: asked, launch: picked }: Extract<HiveEvent, { type: 'openSession' }>): Reduced {
  const id = recordTaskId(state, activityId); // a record id: a kept session opens in the task's live activity, born when none (#629)
  const task = state.tasks.find((c) => taskId(c) === id);
  const live = activityOf(state, id);
  if (!task || !canOpenSession(task, live)) return none(state);
  const session = continueId === undefined ? undefined : continuable(task, state).find((s) => s.id === continueId);
  if (continueId !== undefined && !session) return none(state);
  if (!session?.repo && (live?.worktree === undefined || live.worktreeGone)) return none(state); // #208
  const born = ensureActivity(state, task);
  if (!born) return none(state);
  const agent = session?.agent ?? asked ?? liveDefaultAgent(state); // #925: a resume runs its session's own agent, a new session the one asked for
  const launch = continueId === undefined ? picked : session?.launch; // #257: a resume runs with what its record kept, never the event's
  // #931: a new session runs under the Hive's id only for an agent that takes one; Codex's comes with its first SessionStart
  const sessionId = continueId ?? (AGENTS[agent].canChooseSessionId ? randomUUID() : undefined);
  const startedAt = new Date().toISOString();
  // Appended, never a free worker (#459): a free worker is the fill's, so taking one would still cost the automation a worker; releaseWorker drops it
  const worker: Worker = {
    id: randomUUID(), runId: randomUUID(), activityId: born.activity.id, agent, status: 'working', startedAt, lastEvent: { kind: 'manualStart' },
    ...(sessionId === undefined ? {} : { sessionId }), freeSession: true, ...withLaunch(launch),
    ...sessionBaseline(born.state, task, sessionId), // a resume counts only what it adds (#248)
  };
  const added: State = { ...born.state, workers: [...born.state.workers, worker] };
  // a new session is appended free, a resumed one only used again (#236, #812); one with no id yet only marks the stage (#931)
  const touched = sessionId === undefined ? markFreeRun(added, task) : touchFreeSession(added, task, sessionId, startedAt, agent, launch);
  return onTop({
    state: touched,
    effects: [{
      // #812: the activity as stored, its free run's mark included
      type: 'spawnSession', worker, activity: activityOf(touched, id) ?? born.activity, task, ...(sessionId === undefined ? {} : { sessionId }), continues: continueId !== undefined, ...(session?.repo ? { repo: true } : {}),
      ...(prompt === undefined ? {} : { prompt }), // #758: no rule, the event's prompt rides along
    }],
  }, id);
}

/** The end a free session's hive_done names when its task's stage has no transition for it (#339): `done` or `verdict:<name>`, as NO_TRANSITION
 * writes it. Undefined for a stage run (#134 halts it on purpose) and wherever the end goes on as before: a pending handoff, a stage gone or
 * unknown and a leaving task (advance's own), an approval stage (#268). */
export function freeEndRefused(state: State, worker: Worker, task: Task, verdict?: string): string | undefined {
  const live = activityOf(state, taskId(task));
  const stage = stageOf(state.stages, task.stage);
  if (!worker.freeSession || live?.handoffPending !== undefined || live?.stageGone !== undefined || task.leaving || stage?.approval) return undefined;
  const trigger: Trigger = verdict === undefined ? 'done' : 'verdict';
  if (!inFlow(task)) return exitName(trigger, verdict); // #566: outside the flow no end goes anywhere
  if (!stage) return undefined;
  return exitOf(state, task.stage, trigger, verdict) === undefined ? exitName(trigger, verdict) : undefined;
}

/** hive_done in a free session (#283): the stage ends at once, as a stage run's end does (the transition's sources written, its destination entered,
 * the result merged), with no kill. The session stays open until the user stops it, and the fill cannot take a task a worker holds. A stage run
 * that also holds the task is left running: its own later stage end applies from whatever stage the task is in then (finish reads
 * task.stage), as today. In an approval stage the task awaits the user instead (#268), with the session still open. An end its stage has no
 * transition for ends nothing (#339): only the call's plain result is merged, with no verdict, no checkpoint (no stage ended) and no halt.
 * `result` carries the verdict, `plain` is the call's own. */
export function freeSessionDone(state: State, worker: Worker, result?: Record<string, unknown>, verdict?: string, plain?: Record<string, unknown>): Reduced {
  const task = taskOfWorker(state, worker);
  if (!task) return none(state);
  if (freeEndRefused(state, worker, task, verdict) !== undefined) return none(plain ? withResult(state, task, plain) : state);
  return capturedFirst(state, task, freeSessionEnd(state, worker, task, result, verdict)); // #619
}

// The body freeSessionDone had from `const merged` on (#283, #268, #134, #692, #812, #693)
function freeSessionEnd(state: State, worker: Worker, task: Task, result?: Record<string, unknown>, verdict?: string): Reduced {
  const merged = result ? withResult(state, task, result) : state;
  const live = activityOf(merged, taskId(task));
  const pending = transitionByKey(state.transitions, live?.handoffPending); // #692, #134: the transition the handoff waited on
  const ended: EndOf = verdict === undefined ? { trigger: 'done' } : { trigger: 'verdict', verdict };
  const end: EndOf = worker.sessionId === undefined ? ended : { ...ended, sessionId: worker.sessionId }; // #812: this session ended the stage
  if (pending === undefined && stageOf(state.stages, task.stage)?.approval) { // the stage waits for Aprovar on every end (#268, #693), on the session's activity; no Stop to hold
    const session = worker.sessionId === undefined ? {} : { sessionId: worker.sessionId }; // #812: feedback and the handoff go to it
    const approval = { since: new Date().toISOString(), ...session, ...(verdict === undefined ? {} : { verdict }) }; // #693: the verdict approving fires
    return none(live ? withActivity(merged, { ...live, approval }) : merged);
  }
  const { state: advanced, effects } = pending ? take(withoutPending(merged, task), task, pending, pendingEnd(live, end)) : advance(merged, task, end); // #134: with the feedback it waited on
  return { state: advanced, effects };
}

/** Deleting an activity or dropping its task forgets its terminals (#573, #696): every terminal its activity keeps leaves the state at once,
 * a live one killed (git never runs under one), and every plain one's files go. The exit that follows finds no terminal. A commands stage in
 * flight is stopped with them (#755), its pty killed, with no verdict. A wait ends with them, with no transition (#1181), and an evaluation, its runs
 * aborted (#877). */
export function closeTerminals(state: State, task: Task): Reduced {
  const activity = activityOf(state, taskId(task));
  const slug = slugOf(state, taskId(task));
  const closed = forgetTerminals(state, activity === undefined ? [] : state.terminals.filter((t) => t.activityId === activity.id), () => slug);
  const halted = activity === undefined ? none(closed.state) : haltCommands(closed.state, activity.id);
  const unwaited = activity === undefined ? halted.state : haltWait(halted.state, activity.id); // #1181
  const unjudged = activity === undefined ? none(unwaited) : haltEvaluate(unwaited, activity.id); // #877
  return { state: unjudged.state, effects: [...closed.effects, ...halted.effects, ...unjudged.effects] };
}

/** The first /tasks/:id/open is about to make the worktree (#629): the task's activity is born now, so its setup and worktreeReady have an id
 * to act on. Only on a task canOpenSession allows; one that has its activity keeps it. */
export function createActivity(state: State, { taskId: id }: Extract<HiveEvent, { type: 'createActivity' }>): Reduced {
  const task = state.tasks.find((c) => taskId(c) === id);
  if (!task || !canOpenSession(task, activityOf(state, id))) return none(state);
  return none(ensureActivity(state, task)?.state ?? state);
}
