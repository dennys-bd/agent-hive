// #1090: a benchmark run presses its own gates, through the run daemon's own routes, as a person would press them: which watched tasks hold
// one, where a decomposition's tree goes, and the presses. The watcher calls it between a read and that read's progress.
import { activityOf } from '../activities.js';
import { createsPending, heldConditions } from '../on-approve.js';
import type { DecompositionHive, Intervention, TaskEntry } from '../types.js';
import type { Snapshot, WatchDeps, WatchState } from './watcher.js';

/** A route's answer with an error status (spec decision 5): a refusal, which ends the round. Its message quotes the route's own error. Any
 *  other failure (a timeout, a refused connection) got no answer, so the next read tries again. */
export class RefusedError extends Error {}

/** A watched task holding a gate the run presses: its activity, its id and key, the stage, and whether its decomposition is still to write. */
export interface Gate { activityId: string; taskId: string; key: string; stage: string; isDecomposition: boolean }
/** One read's presses: the interventions recorded, and the reason of a refusal, or of a press that got no answer. */
export interface Pressed { pressed: Intervention[]; refused?: string; missed?: string }
type PressDeps = Pick<WatchDeps, 'client' | 'now' | 'entryStage'>;

const NO_ENTRY = 'no entry to write the decomposition in';

/** Every watched task awaiting approval on a stage that is not manual, in seed order (decision 2). Tasks still to create (#1240) go through their
 *  own route, since the approve route refuses them (decision 3). A wait something outside still holds is no gate yet (#1268). */
export function gatesOf(watch: WatchState, snapshot: Snapshot, manualStages: readonly string[]): Gate[] {
  return watch.tasks.flatMap(({ itemId, key }): Gate[] => {
    const task = snapshot.tasks.find((t) => t.item.itemId === itemId);
    const activity = activityOf(snapshot, itemId);
    if (task?.stage === undefined || activity?.approval === undefined || manualStages.includes(task.stage)) return [];
    if (heldConditions(snapshot, task).length > 0) return []; // #1268: the route refuses it until they pass, and a refusal ends the round
    return [{ activityId: activity.id, taskId: task.item.id, key, stage: task.stage, isDecomposition: createsPending(snapshot, task) }];
  });
}

/** Where the tree is written (decision 3): the suggested entry, else the offered entry on the run's entry stage; with neither, nowhere. */
export const entryOf = (hive: Pick<DecompositionHive, 'entries' | 'entry'> | undefined, entryStage: string): TaskEntry | undefined =>
  hive?.entry ?? hive?.entries.find((e) => e !== null && e.stage === entryStage);

async function pressOne(gate: Gate, deps: PressDeps): Promise<Intervention> {
  if (gate.isDecomposition) {
    const entry = entryOf(await deps.client.decompositionPreview(gate.activityId), deps.entryStage);
    if (entry === undefined) throw new RefusedError(NO_ENTRY);
    await deps.client.writeDecomposition(gate.activityId, entry);
  } else {
    await deps.client.approve(gate.activityId);
  }
  return { at: deps.now().toISOString(), action: gate.isDecomposition ? 'decomposition' : 'approve', detail: `${gate.key} · ${gate.stage}`, by: 'run' };
}

const reasonOf = (gate: Gate, err: unknown): string =>
  `${gate.taskId}: its ${gate.stage} approval was refused: ${err instanceof Error ? err.message : String(err)}`;

/** Presses each gate once, in order. A refusal stops the presses with its reason; a press with no answer stops this read's presses, and the
 *  next read, which still sees the gate, tries again. Once a press lands the activity holds no approval, so no gate is pressed twice.
 *  ponytail: a press that landed but timed out records no intervention; record it on the next read if the timeline must be exact */
export async function pressGates(gates: readonly Gate[], deps: PressDeps): Promise<Pressed> {
  const pressed: Intervention[] = [];
  for (const gate of gates) {
    try {
      pressed.push(await pressOne(gate, deps));
    } catch (err) {
      return err instanceof RefusedError ? { pressed, refused: reasonOf(gate, err) } : { pressed, missed: reasonOf(gate, err) };
    }
  }
  return { pressed };
}

/** The daemon's interventions and the run's own, in time order (decision 6): one list for the timeline, told apart by `by`. */
export const mergedInterventions = (daemon: readonly Intervention[], run: readonly Intervention[]): Intervention[] =>
  [...daemon, ...run].sort((a, b) => a.at.localeCompare(b.at));
