import { randomUUID } from 'node:crypto';
import { heldSession, isLocalActivityId, taskOfActivity, isPlainTerminal } from './activities.js';
import { ranAgent } from './agents.js';
import { type Machine, pathsOf } from './machine.js';
import { localSessionsOf } from './local-sessions.js';
import { withLaunch } from './launch-pick.js';
import { touchFreeSession } from './record-kit.js';
import { ensureActivity, none, type Reduced, releaseRun, releaseWorker } from './reducer-kit.js';
import { withLocal } from './session-copy.js';
import { canOpenSession, LOCAL_SLUG } from './tasks.js';
import type { Activity, AgentId, Effect, HiveEvent, LaunchPick, Session, State, Terminal, Worker } from './types.js';

// Kept terminals (#696), out of runs.ts: a terminal sleeps with no pty, keeps its cwd and wakes in the same id until it is forgotten. A
// command's run (#300) is the console's, never kept. Pure: every function returns new objects.

/** A terminal's kill names its activity's slug, or the workspace shell's on a local one (#292, #629), read off its id: a removed workspace's
 * local activity is gone before its terminals are (#696). */
export const terminalSlug = (state: State, terminal: Terminal): string =>
  (isLocalActivityId(terminal.activityId) ? LOCAL_SLUG : state.activities.find((a) => a.id === terminal.activityId)?.slug ?? '');

/** The live plain terminal with that id: the only kind that sleeps. */
export const liveShell = (state: Pick<State, 'terminals'>, terminalId: string): Terminal | undefined =>
  state.terminals.find((t) => t.terminalId === terminalId && isPlainTerminal(t) && t.asleep === undefined);

// What the shim's read loop cannot take (#696): a folder holding a line break would split it
const LINE_BREAK = /[\r\n]/;

const isWithin = (path: string, root: string, paths: Machine['paths']): boolean => {
  const rel = paths.relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${paths.sep}`) && !paths.isAbsolute(rel);
};

// #929: the reducer holds no machine, so the flavour is read off the root. A terminal's root is absolute on its own machine, and only a
// posix one starts with a lone / (a win32 root starts with a drive, a UNC one with \\)
const pathsOfRoot = (root: string): Machine['paths'] => pathsOf(root.startsWith('/') ? 'linux' : 'win32');

/** The folder the shim ran in (#932), as posted: kept when it is an absolute path on one line inside `root` (the terminal's own folder), else
 * undefined and the register falls back to the terminal's cwd. Codex trusts the run's folder outright, so a folder the Hive does not manage (a
 * repository cloned and cd'ed into) keeps Codex's own folder-trust screen. Here, not in shim.ts, since the reducer reads it too (#347). */
export const capturedCwd = (value: unknown, root: string | undefined): string | undefined => {
  if (typeof value !== 'string' || LINE_BREAK.test(value) || root === undefined || root === '') return undefined;
  const paths = pathsOfRoot(root);
  return paths.isAbsolute(value) && isWithin(value, root, paths) ? value : undefined;
};

/** The free sessions the shim captured in a terminal (#696) end with it: their claude dies with its shell, so their runs close as their exit
 * would. */
export function endCaptured(state: State, terminalId: string, end = Date.now()): State {
  return state.workers
    .filter((w) => w.terminalId === terminalId && w.status !== 'empty')
    .reduce((acc, w) => ({ ...releaseRun(acc, w, end), workers: releaseWorker(acc.workers, w) }), state);
}

/** Terminals leaving the state with their activity (#573, #696): the sessions captured in each end, a live one is killed (git never runs under
 * one, and no pty outlives its line) and every plain one's files go. `slug` names a kill's, read before the activity went. */
export function forgetTerminals(state: State, own: Terminal[], slug: (terminal: Terminal) => string): Reduced {
  if (own.length === 0) return none(state);
  const left: State = { ...state, terminals: state.terminals.filter((t) => !own.includes(t)) };
  return {
    state: own.reduce((acc, t) => endCaptured(acc, t.terminalId), left),
    effects: own.flatMap((t): Effect[] => [
      ...(t.asleep ? [] : [{ type: 'kill' as const, slug: slug(t), ptyId: t.terminalId }]),
      ...(isPlainTerminal(t) ? [{ type: 'dropTerminalFiles' as const, terminalId: t.terminalId }] : []),
    ]),
  };
}

/** The terminals of an activity that is gone (#696): pruneWork drops a task's once all its tasks left, withLocalActivities a removed workspace's
 * local one, and neither knows about terminals. A task activity pruneWork keeps with no task (#861) is reached from no row, so its terminals
 * go too: the last stage closes none. `before` is the state that still had the activity, for the kill's slug. */
export function dropOrphanTerminals(state: State, before: State): Reduced {
  const ids = new Set(state.activities.filter((a) => a.kind !== 'task' || taskOfActivity(state, a.id) !== undefined).map((a) => a.id));
  return forgetTerminals(state, state.terminals.filter((t) => !ids.has(t.activityId)), (t) => terminalSlug(before, t));
}

/** `terminal` asleep in `state`, on `cwd` when one was read, else on the one it held; the sessions captured in it end. */
export function slept(state: State, terminal: Terminal, cwd?: string): State {
  const asleep: Terminal = { ...terminal, asleep: true, ...(cwd === undefined ? {} : { cwd }) };
  return endCaptured({ ...state, terminals: state.terminals.map((t) => (t === terminal ? asleep : t)) }, terminal.terminalId);
}

/** The server read the shell's cwd (or could not): the terminal sleeps on it and its pty is killed; the exit that follows finds it asleep. */
export function sleepTerminal(state: State, { terminalId, cwd }: Extract<HiveEvent, { type: 'sleepTerminal' }>): Reduced {
  const terminal = liveShell(state, terminalId);
  if (!terminal) return none(state);
  return { state: slept(state, terminal, cwd), effects: [{ type: 'kill', slug: terminalSlug(state, terminal), ptyId: terminalId }] };
}

// Whether the terminal's activity can run it again: openTerminal's checks on a task's (#208), its workspace still in the Comb on a local one
function canWake(state: State, activity: Activity): boolean {
  if (activity.kind === 'local') return state.workspaces.includes(activity.workspace);
  const task = taskOfActivity(state, activity.id);
  return task !== undefined && canOpenSession(task, activity) && activity.worktree !== undefined && !activity.worktreeGone;
}

/** A sleeping terminal spawns again in its own id, so the layout's tab, its line and its files keep pointing at it. */
export function wakeTerminal(state: State, { terminalId }: Extract<HiveEvent, { type: 'wakeTerminal' }>): Reduced {
  const terminal = state.terminals.find((t) => t.terminalId === terminalId && t.asleep === true);
  const activity = terminal && state.activities.find((a) => a.id === terminal.activityId);
  if (!terminal || !activity || !canWake(state, activity)) return none(state);
  const { asleep: _asleep, ...rest } = terminal;
  const woken: Terminal = { ...rest, woken: true };
  const task = activity.kind === 'task' ? taskOfActivity(state, activity.id) : undefined;
  return {
    state: { ...state, terminals: state.terminals.map((t) => (t === terminal ? woken : t)) },
    effects: [{ type: 'spawnTerminal', terminal: woken, activity, ...(task === undefined ? {} : { task }) }],
  };
}

/** Forget: a sleeping terminal goes for good, its scrollback and history with it. A live one is never forgotten. */
export function forgetTerminal(state: State, { terminalId }: Extract<HiveEvent, { type: 'forgetTerminal' }>): Reduced {
  const terminal = state.terminals.find((t) => t.terminalId === terminalId && t.asleep === true);
  if (!terminal) return none(state);
  return { state: { ...state, terminals: state.terminals.filter((t) => t !== terminal) }, effects: [{ type: 'dropTerminalFiles', terminalId }] };
}

/** Where a captured session is recorded (#590, #812): the task's sessions, free as openSession's, or the workspace's local ones, with its agent
 * and the picks it was opened with (#257). Undefined when that place is gone: a local activity's workspace out of the Comb, a task activity with no task. A free run that starts with
 * no id (a captured Codex, #932, or a Codex opened from a menu or the dialog, #931) is recorded here at its first SessionStart. */
export function recordCapturedSession(state: State, activity: Activity, sessionId: string, at: string, agent: AgentId, launch?: LaunchPick): State | undefined {
  if (activity.kind === 'local') {
    if (!state.workspaces.includes(activity.workspace)) return undefined;
    const held = localSessionsOf(state, activity.workspace);
    const created: Session = { id: sessionId, startedAt: at, stages: [], lastUsedAt: at, agent, ...withLaunch(launch) };
    // #347: a resume is the same conversation: a session already listed is only used again, as touchFreeSession does a task's
    const sessions = held.some((s) => s.id === sessionId) ? held.map((s) => (s.id === sessionId ? { ...s, lastUsedAt: at } : s)) : [...held, created];
    return withLocal(state, activity.workspace, sessions);
  }
  const task = taskOfActivity(state, activity.id);
  return task && touchFreeSession(state, task, sessionId, at, agent, launch);
}

// The captured worker in its activity, its session recorded; one with no id yet (#932) waits for its SessionStart, still refused where
// recordCapturedSession would find no place
function withCapturedSession(state: State, activity: Activity, worker: Worker, at: string): State | undefined {
  const held: State = { ...state, workers: [...state.workers, worker] };
  if (worker.sessionId !== undefined) return recordCapturedSession(held, activity, worker.sessionId, at, ranAgent(worker), worker.launch);
  const hasPlace = activity.kind === 'local' ? state.workspaces.includes(activity.workspace) : taskOfActivity(state, activity.id) !== undefined;
  return hasPlace ? held : undefined;
}

// #347: the live activity a held session's run belongs to: a local record's own; a task record's task's live activity, born when it has none,
// as openSession's for a kept session (#629). Undefined when that place is gone
function ownerOf(state: State, recordId: string): { state: State; activity: Activity } | undefined {
  if (isLocalActivityId(recordId)) {
    const activity = state.activities.find((a) => a.id === recordId);
    return activity && { state, activity };
  }
  const task = taskOfActivity(state, recordId);
  return task && ensureActivity(state, task);
}

// #248: a resumed transcript already holds its old turns: the run measures its first delta from the session's last total
const baselineOf = (state: State, sessionId: string): Pick<Worker, 'tokens'> => {
  const tokens = heldSession(state, sessionId)?.session.tokens;
  return tokens === undefined ? {} : { tokens };
};

/** The shim's register (#696): a free session of the terminal's activity, appended outside the cap like any free session (#459), with the
 * run id the route drew, the agent the shim named and the session id the route drew for it, if any (#932). A resume (#347) of a held session
 * runs in the activity holding it, under its id; one whose id is not known yet starts in the terminal's activity with none. Its run lives in
 * the terminal's pty, so nothing spawns. A sleeping or unknown terminal, a command's run or an activity gone: the same state. */
export function captureSession(state: State, { terminalId, runId, agent, sessionId, resume }: Extract<HiveEvent, { type: 'captureSession' }>): Reduced {
  const terminal = liveShell(state, terminalId);
  const own = terminal && state.activities.find((a) => a.id === terminal.activityId);
  if (!own) return none(state);
  const placed = resume?.activityId === undefined ? { state, activity: own } : ownerOf(state, resume.activityId);
  if (!placed) return none(state);
  const id = resume === undefined ? sessionId : resume.sessionId;
  const startedAt = new Date().toISOString();
  const worker: Worker = {
    id: randomUUID(), runId, activityId: placed.activity.id, status: 'working', startedAt, lastEvent: { kind: 'manualStart' },
    ...(id === undefined ? {} : { sessionId: id, ...baselineOf(state, id) }), freeSession: true, terminalId, agent,
    ...(resume === undefined ? {} : { resumed: true as const }),
  };
  return none(withCapturedSession(placed.state, placed.activity, worker, startedAt) ?? state);
}

/** A resumed capture's first SessionStart (#347), which names the conversation the user picked (-c, the picker, Codex's --last) or one the
 * register could not place. A cwd outside the terminal's folder (a Codex rollout of another checkout) releases the worker with nothing
 * recorded: the run goes on unregistered, as does one naming a session another live run holds. A session an activity holds takes the worker there, its session used again and its tokens the
 * baseline (#248); the run keeps the args it started with. Undefined: firstFreeSession records it where it runs. `state` carries the id. */
export function resumedStart(state: State, worker: Worker, id: string, cwd: unknown): State | undefined {
  const terminal = state.terminals.find((t) => t.terminalId === worker.terminalId);
  // claude -c on a conversation a stage run still runs: two workers on one id would split its hooks, as the register's refusal says
  const isTaken = state.workers.some((w) => w.runId !== worker.runId && w.status !== 'empty' && w.sessionId === id);
  if (capturedCwd(cwd, terminal?.cwd) === undefined || isTaken) return { ...state, workers: releaseWorker(state.workers, worker) };
  const held = heldSession(state, id);
  const placed = held && ownerOf(state, held.record.id);
  if (!held || !placed) return undefined;
  const { tokens } = held.session;
  const moved: State = {
    ...placed.state,
    workers: placed.state.workers.map((w) => (w.runId === worker.runId ? { ...w, activityId: placed.activity.id, ...(tokens === undefined ? {} : { tokens }) } : w)),
  };
  return recordCapturedSession(moved, placed.activity, id, worker.startedAt ?? new Date().toISOString(), ranAgent(worker), worker.launch) ?? moved;
}
