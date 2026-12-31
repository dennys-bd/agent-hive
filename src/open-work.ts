// What a Quit stops and what holds shutdown when done (#1201), grouped by activity. Pure, with no node: import: the server answers the first
// list in GET /ptys and the page derives the second from its own state.
import { activityOfWorker, heldRun, taskOfActivity } from './activities.js';
import { isLocked } from './benchmark/arms.js';
import { holdsDrain, taskLabel } from './tasks.js';
import { type Activity, type Experiment, OPEN_WORK_KINDS, type OpenWork, type OpenWorkGroup, type OpenWorkItem, type State, type Terminal, type Worker } from './types.js';

type WorkState = Pick<State, 'activities' | 'activityRecords' | 'benchmark' | 'stages' | 'tasks' | 'terminals' | 'workers'>;
interface Entry { key: string; title: string; item: OpenWorkItem }

export const NO_OPEN_WORK: OpenWork = { groups: [], experiments: [] };
export const hasOpenWork = (work: OpenWork): boolean => work.groups.length > 0 || work.experiments.length > 0;

const isOccupied = (worker: Worker): boolean => worker.status !== 'empty';
const stageItem = (name: string | undefined): OpenWorkItem => (name === undefined ? { kind: 'stage' } : { kind: 'stage', name });

function titleOf(state: WorkState, activity: Activity): string {
  const task = taskOfActivity(state, activity.id);
  return task === undefined ? activity.workspace : taskLabel(task);
}

// Total on purpose: a worker whose task or activity is gone is still killed and still holds the shutdown, so it still gets a line
function workerEntry(state: WorkState, worker: Worker): Entry {
  const activity = activityOfWorker(state, worker);
  const stage = worker.stage ?? (activity === undefined ? undefined : taskOfActivity(state, activity.id)?.stage);
  const item: OpenWorkItem = worker.freeSession ? { kind: 'session' } : stageItem(stage);
  return activity === undefined ? { key: worker.id, title: stage ?? worker.id, item } : { key: activity.id, title: titleOf(state, activity), item };
}

const stageEntries = (state: WorkState, runOf: (activity: Activity) => { stage: string } | undefined): Entry[] =>
  state.activities.flatMap((activity) => {
    const run = runOf(activity);
    return run === undefined ? [] : [{ key: activity.id, title: titleOf(state, activity), item: stageItem(run.stage) }];
  });

function terminalEntry(state: WorkState, terminal: Terminal): Entry {
  const activity = state.activities.find((a) => a.id === terminal.activityId);
  const run = terminal.command ?? terminal.line; // #972: the box says what the stop would end, a typed line included
  const item: OpenWorkItem = run === undefined ? { kind: 'terminal' } : { kind: 'command', name: run };
  return { key: terminal.activityId, title: activity === undefined ? terminal.terminalId : titleOf(state, activity), item };
}

// One group per activity, in the order of its first entry
const grouped = (entries: readonly Entry[]): OpenWorkGroup[] =>
  [...new Set(entries.map((e) => e.key))].map((key) => {
    const own = entries.filter((e) => e.key === key);
    return { title: own[0].title, items: own.map((e) => e.item) };
  });

const namesOf = (state: WorkState, isListed: (experiment: Experiment) => boolean): string[] =>
  state.benchmark.experiments.filter(isListed).map((e) => e.name);

/** What a stop kills or interrupts: the live runs, the commands and evaluate stages, the awake terminals and the experiments `isInterrupted`
 * accepts. A wait stage is persisted and goes on after the boot, so it is not here. */
export function stoppedByQuit(state: WorkState, isInterrupted: (experiment: Experiment) => boolean): OpenWork {
  const occupied = state.workers.filter(isOccupied);
  const hosts = new Set(occupied.map((w) => w.terminalId)); // #696: a captured session lives in its terminal's pty: one process, one line
  const runs = occupied.filter((w) => w.runId !== undefined).map((w) => workerEntry(state, w));
  const terminals = state.terminals.filter((t) => t.asleep === undefined && !hosts.has(t.terminalId)).map((t) => terminalEntry(state, t));
  return { groups: grouped([...runs, ...stageEntries(state, heldRun), ...terminals]), experiments: namesOf(state, isInterrupted) };
}

/** What shutdown when done waits for: the rule of drainForShutdown (orchestrator.ts), as a list. A worker its idle window closed stays listed
 * until its exit frees it. A terminal holds nothing. */
export function holdsShutdown(state: WorkState): OpenWork {
  const held = new Set(state.activities.map((a) => heldRun(a)?.workerId)); // listed by their activity's stage below
  const workers = state.workers.filter((w) => isOccupied(w) && !held.has(w.id)).map((w) => workerEntry(state, w));
  const merging = (a: Activity): { stage: string } | undefined => { // #1240: an approval's merge names the task's stage, since it has none of its own
    const stage = taskOfActivity(state, a.id)?.stage;
    return stage === undefined ? undefined : { stage };
  };
  const actions = stageEntries(state, (a) => (holdsDrain(a, state.stages) ? a.commands ?? a.evaluate ?? a.wait ?? merging(a) : undefined)); // drainForShutdown's rule (#1230)
  return { groups: grouped([...workers, ...actions]), experiments: namesOf(state, isLocked) };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isItem = (value: unknown): value is OpenWorkItem =>
  isRecord(value) && (OPEN_WORK_KINDS as readonly unknown[]).includes(value.kind) && (value.name === undefined || typeof value.name === 'string');
const isGroup = (value: unknown): value is OpenWorkGroup =>
  isRecord(value) && typeof value.title === 'string' && Array.isArray(value.items) && value.items.every(isItem);

/** The guard of the daemon's answer, which the viewer reads over HTTP. */
export const isOpenWork = (value: unknown): value is OpenWork =>
  isRecord(value) && Array.isArray(value.groups) && value.groups.every(isGroup) && Array.isArray(value.experiments) && value.experiments.every((e) => typeof e === 'string');
