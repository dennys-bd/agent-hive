// The automation's next picks (#1394): each task's place among the ones a freed worker takes, and why every other one waits. Read with the
// fill's own predicates, so neither is a second opinion on what it does. Pure: derived at each send, never saved. The place is a forecast: a
// session that ends its stage, a poll or a blocker read right before a start can change it.
import { gateOf, type Gate, signalAllows, startable } from './fill.js';
import { hasRoom, stageWorkerCount, workspaceWorkerCount } from './reducer-kit.js';
import { durationMs, inFlow, isBlocked, isDue, isQueued, isStarted, resolveWorkspace, stageOf, taskId } from './tasks.js';
import type { EventsPayload, NextPicks, Stage, StartHold, State, Task } from './types.js';
import { hasBudget, usageTotals, withinLimit } from './usage.js';

interface Walk { places: Map<string, number>; past: Map<string, StartHold[]> }

const limitInForce = (state: State, gate: Gate): number => gate.maxWorkers ?? state.maxConcurrent;

const workspaceOf = (state: State, task: Task): string | undefined => resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks);

// The stage's cap when it has no room beside the `ahead` picks that will run in it; with none ahead, stageHasRoom's own answer
function stageHolds(state: State, gate: Gate, stage: string, ahead: number): StartHold[] {
  if (!Object.hasOwn(gate.stageCaps, stage)) return [];
  const limit = gate.stageCaps[stage];
  const used = stageWorkerCount(state, stage);
  return used + ahead < limit ? [] : [{ kind: 'stageLimit', used, ahead, limit }];
}

// The same for the workspace's cap (#1401); with none ahead, workspaceHasRoom's own answer
function workspaceHolds(state: State, workspace: string | undefined, ahead: number): StartHold[] {
  const caps = state.workspaceCaps ?? {};
  if (workspace === undefined || !Object.hasOwn(caps, workspace)) return [];
  const limit = caps[workspace];
  const used = workspaceWorkerCount(state, workspace);
  return used + ahead < limit ? [] : [{ kind: 'workspaceLimit', workspace, used, ahead, limit }];
}

// startable once, in order: a task takes the next place while its stage and its workspace have room beside the picks before it; the others
// are `past` the caps that hold them. Nothing has a place while a worker is free (a ready task has already started), nor while the budget or a
// limit of 0 starts none
function walk(state: State, gate: Gate, now: number): Walk {
  const places = new Map<string, number>();
  const past = new Map<string, StartHold[]>();
  if (hasRoom(state.workers, gate.maxWorkers) || limitInForce(state, gate) === 0 || !hasBudget(state.usage, state.budget, now)) return { places, past };
  const inStage = new Map<string, number>();
  const inWorkspace = new Map<string | undefined, number>();
  for (const task of startable(state, gate, now)) {
    if (!inFlow(task)) continue;
    const workspace = workspaceOf(state, task);
    const stageAhead = inStage.get(task.stage) ?? 0;
    const workspaceAhead = inWorkspace.get(workspace) ?? 0;
    const holds = [...stageHolds(state, gate, task.stage, stageAhead), ...workspaceHolds(state, workspace, workspaceAhead)];
    if (holds.length > 0) {
      past.set(taskId(task), holds);
      continue;
    }
    places.set(taskId(task), places.size + 1);
    inStage.set(task.stage, stageAhead + 1);
    inWorkspace.set(workspace, workspaceAhead + 1);
  }
  return { places, past };
}

// Whether the fill would consider the task once its auto is on and its blockers close; the others (stopped, failed, running, in approval,
// leaving, an epic, a stage no worker runs) say what they are in their own box
const isConsidered = (state: State, task: Task): boolean =>
  isQueued({ ...task, auto: true, item: { ...task.item, blockedBy: [], inheritedBlockedBy: [] } }, state.stages, state);

function delayHold(task: Task, stage: Stage): StartHold {
  const due = new Date(Date.parse(task.enteredAt ?? '') + (durationMs(stage.after ?? '') ?? Number.NaN)); // a delay has no upper bound, a Date does, and toISOString throws past it
  return Number.isNaN(due.getTime()) ? { kind: 'delay' } : { kind: 'delay', dueAt: due.toISOString() };
}

const signalHold = (state: State, gate: Gate, task: Task): StartHold =>
  ({ kind: 'signal', effect: isStarted(state, task) ? 'noResume' : gate.behaviour.newTasks === 'tree' ? 'newTasksFromTree' : 'noNewTasks' });

// The window that is spent, the hour first when both are
function budgetHolds(state: State, now: number): StartHold[] {
  const { hour, day } = usageTotals(state.usage, now);
  const { maxTokensPerHour, maxTokensPerDay } = state.budget;
  if (maxTokensPerHour !== undefined && !withinLimit(hour, maxTokensPerHour)) return [{ kind: 'budget', window: 'hour', used: hour, limit: maxTokensPerHour }];
  if (maxTokensPerDay !== undefined && !withinLimit(day, maxTokensPerDay)) return [{ kind: 'budget', window: 'day', used: day, limit: maxTokensPerDay }];
  return [];
}

// Every gate that holds the task, each read with the fill's predicate, in StartHold's order
function holdsOf(state: State, gate: Gate, task: Task, stage: Stage, now: number): StartHold[] {
  const workspace = workspaceOf(state, task);
  return [
    ...(task.auto ? [] : [{ kind: 'autoOff' } as const]),
    ...(workspace === undefined ? [{ kind: 'noWorkspace' } as const] : []),
    ...(isBlocked(task.item) ? [{ kind: 'blocked' } as const] : []),
    ...(isDue(task, stage, now) ? [] : [delayHold(task, stage)]),
    ...stageHolds(state, gate, stage.name, 0),
    ...workspaceHolds(state, workspace, 0),
    // ponytail: under `tree` this walks the task's whole tree, for each task; decide once per root if a tree of hundreds ever slows a send
    ...(signalAllows(state, gate, task) ? [] : [signalHold(state, gate, task)]),
    ...budgetHolds(state, now),
    ...(limitInForce(state, gate) === 0 ? [{ kind: 'workerLimit' } as const] : []),
  ];
}

/** The places and the holds of every task at `now`. A task no gate holds while there is room is in neither: it is about to start, or its
 * blockers are being read (#1256). */
export function nextPicks(state: State, now: number): NextPicks {
  const gate = gateOf(state, now);
  const { places, past } = walk(state, gate, now);
  const holds = state.tasks.flatMap((task): [string, StartHold[]][] => {
    const id = taskId(task);
    const stage = stageOf(state.stages, task.stage);
    if (places.has(id) || stage === undefined || !isConsidered(state, task)) return [];
    const found = past.get(id) ?? holdsOf(state, gate, task, stage, now); // past the walk: startable, so nothing but the caps holds it
    return found.length === 0 ? [] : [[id, found]];
  });
  return { places: Object.fromEntries(places), holds: Object.fromEntries(holds) };
}

/** The part of a payload the clock moves on its own (#1394): the tick compares it with the last one sent. Undefined in setup mode. */
export const picksSent = (payload: EventsPayload): Pick<Extract<EventsPayload, State>, 'effective' | 'picks'> | undefined =>
  ('workers' in payload ? { effective: payload.effective, picks: payload.picks } : undefined);
