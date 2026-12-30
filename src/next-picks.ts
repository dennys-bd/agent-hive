// The automation's next picks (#1394): each task's place among the ones a freed worker takes, and why every other one waits. Read with the
// fill's own predicates, so neither is a second opinion on what it does. Pure: derived at each send, never saved. The place is a forecast: a
// session that ends its stage, a poll or a blocker read right before a start can change it.
import { gateOf, type Gate, signalAllows, startable } from './fill.js';
import { hasRoom, stageHasRoom, stageWorkerCount } from './reducer-kit.js';
import { durationMs, inFlow, isBlocked, isDue, isQueued, isStarted, resolveWorkspace, stageOf, taskId } from './tasks.js';
import type { EventsPayload, NextPicks, Stage, StartHold, State, Task } from './types.js';
import { hasBudget, usageTotals, withinLimit } from './usage.js';

interface Walk { places: Map<string, number>; past: Map<string, StartHold> }

const limitInForce = (state: State, gate: Gate): number => gate.maxWorkers ?? state.maxConcurrent;

// startable once, in order: a task takes the next place while its stage has room beside the picks before it; the stage's others are `past` it.
// Nothing has a place while a worker is free (a ready task has already started), nor while the budget or a limit of 0 starts none
function walk(state: State, gate: Gate, now: number): Walk {
  const places = new Map<string, number>();
  const past = new Map<string, StartHold>();
  if (hasRoom(state.workers, gate.maxWorkers) || limitInForce(state, gate) === 0 || !hasBudget(state.usage, state.budget, now)) return { places, past };
  const taken = new Map<string, number>();
  for (const task of startable(state, gate, now)) {
    if (!inFlow(task)) continue;
    const ahead = taken.get(task.stage) ?? 0;
    const used = stageWorkerCount(state, task.stage);
    const limit = Object.hasOwn(gate.stageCaps, task.stage) ? gate.stageCaps[task.stage] : undefined;
    if (limit !== undefined && used + ahead >= limit) {
      past.set(taskId(task), { kind: 'stageLimit', used, ahead, limit });
      continue;
    }
    places.set(taskId(task), places.size + 1);
    taken.set(task.stage, ahead + 1);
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
  const isPlaced = resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks) !== undefined;
  return [
    ...(task.auto ? [] : [{ kind: 'autoOff' } as const]),
    ...(isPlaced ? [] : [{ kind: 'noWorkspace' } as const]),
    ...(isBlocked(task.item) ? [{ kind: 'blocked' } as const] : []),
    ...(isDue(task, stage, now) ? [] : [delayHold(task, stage)]),
    ...(stageHasRoom(state, stage.name, gate.stageCaps) ? [] : [{ kind: 'stageLimit', used: stageWorkerCount(state, stage.name), ahead: 0, limit: gate.stageCaps[stage.name] } as const]),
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
    const behind = past.get(id);
    const found = behind === undefined ? holdsOf(state, gate, task, stage, now) : [behind]; // past the walk: startable, so nothing else holds it
    return found.length === 0 ? [] : [[id, found]];
  });
  return { places: Object.fromEntries(places), holds: Object.fromEntries(holds) };
}

/** The part of a payload the clock moves on its own (#1394): the tick compares it with the last one sent. Undefined in setup mode. */
export const picksSent = (payload: EventsPayload): Pick<Extract<EventsPayload, State>, 'effective' | 'picks'> | undefined =>
  ('workers' in payload ? { effective: payload.effective, picks: payload.picks } : undefined);
