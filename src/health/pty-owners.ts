// Whose each pty is (#978), read from the state at each table: health itself never holds a state.
import { activityOf, isPlainTerminal, localActivityId, terminalsIn, workersIn } from '../activities.js';
import { type Activity, LOCAL_MACHINE, type SleptRun, type State } from '../types.js';
import type { PtyRef, PtyRole } from './types.js';

export interface PtyOwner extends PtyRef { activityId: string; role: PtyRole; isLive: boolean }
/** What health knows of the state. running: the ids of the activities where an agent works or a command runs. */
export interface HealthOwners { ptys: PtyOwner[]; running: ReadonlySet<string> }
export const NO_OWNERS: HealthOwners = { ptys: [], running: new Set() };

export type OwnerState = Pick<State, 'activities' | 'activityRecords' | 'workers' | 'terminals' | 'slept'>;
type RootOf = (activity: Activity, ptyId: string) => number | undefined;

const sleptIn = (state: OwnerState, { taskId, workspace }: SleptRun): string | undefined => {
  if (taskId !== undefined) return activityOf(state, taskId)?.id;
  return workspace === undefined ? undefined : localActivityId(workspace);
};

function ptysOf(state: OwnerState, activity: Activity, rootOf: RootOf): PtyOwner[] {
  const live = (id: string, role: PtyRole): PtyOwner => {
    const root = rootOf(activity, id); // a session captured in a terminal (#696) has none: the terminal's pty runs it
    return { id, activityId: activity.id, role, isLive: true, ...(root === undefined ? {} : { root }) };
  };
  const asleep = (id: string, role: PtyRole): PtyOwner => ({ id, activityId: activity.id, role, isLive: false });
  return [
    ...workersIn(state.workers, activity.id).flatMap(({ runId }) => (runId === undefined ? [] : [live(runId, 'session')])),
    ...state.terminals.filter((t) => t.activityId === activity.id)
      .map((t) => (t.asleep ? asleep : live)(t.terminalId, isPlainTerminal(t) ? 'terminal' : 'command')),
    ...(activity.commands === undefined ? [] : [live(activity.commands.ptyId, 'command')]),
    ...(state.slept ?? []).filter((run) => sleptIn(state, run) === activity.id).map((run) => asleep(run.ptyId, 'session')),
  ];
}

// A waiting, held or backing-off agent is not running: it is what holds memory while nothing happens
const isRunning = (state: OwnerState, { id, commands, evaluate }: Activity): boolean =>
  commands !== undefined || evaluate !== undefined // the worker an evaluate stage holds names no activity
  || workersIn(state.workers, id).some(({ status }) => status === 'working') || terminalsIn(state.terminals, id).some((t) => !isPlainTerminal(t));

/** The ptys of the activities on this machine, and every activity that runs. A distro's pids are its own (#979). */
export function ptyOwners(state: OwnerState, rootOf: RootOf): HealthOwners {
  const isHere = ({ machine }: Activity): boolean => machine === undefined || machine === LOCAL_MACHINE;
  return {
    ptys: state.activities.filter(isHere).flatMap((activity) => ptysOf(state, activity, rootOf)),
    running: new Set(state.activities.filter((activity) => isRunning(state, activity)).map(({ id }) => id)),
  };
}
