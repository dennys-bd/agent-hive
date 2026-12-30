import { inFlow } from './tasks.js';
import type { Activity, ActivityRecord, Stage, State, Task, TaskUsage, Transition } from './types.js';

// #861: a save that renamed stages, as one map applied once per value (so A ↔ B swaps), over every State field the audit found naming a
// stage or holding a transitionKey (plan Task 1). The stages and transitions too, so no reduction between this and setStages reads a task in
// a stage the state does not have. Pure: new objects only.

type Rename = (name: string) => string;

// A transitionKey (transitions.ts) is JSON [from, when, verdict]: only `from` names a stage
function rekeyed(key: string, rename: Rename): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return key; // not a transitionKey: nothing in it names a stage
  }
  if (!Array.isArray(parsed)) return key;
  const [from, ...rest]: unknown[] = parsed;
  return typeof from === 'string' ? JSON.stringify([rename(from), ...rest]) : key;
}

const keysRenamed = <T>(map: Record<string, T>, rename: Rename): Record<string, T> =>
  Object.fromEntries(Object.entries(map).map(([key, value]) => [rename(key), value]));

function renamedTask(task: Task, stage: Rename, key: Rename): Task {
  const { epic } = task.item;
  return { ...task, ...(inFlow(task) ? { stage: stage(task.stage) } : {}), ...(epic === undefined ? {} : { item: { ...task.item, epic: { ...epic, switchAt: stage(epic.switchAt) } } }), ...(task.ending === undefined ? {} : { ending: key(task.ending) }) }; // #1393
}

function renamedActivity(a: Activity, stage: Rename, key: Rename): Activity {
  return {
    ...a,
    ...(a.stageStart === undefined ? {} : { stageStart: { ...a.stageStart, stage: stage(a.stageStart.stage), ...(a.stageStart.after === undefined ? {} : { after: stage(a.stageStart.after) }) } }),
    ...(a.tries === undefined ? {} : { tries: keysRenamed(a.tries, key) }),
    ...(a.via === undefined ? {} : { via: key(a.via) }),
    ...(a.handoffPending === undefined ? {} : { handoffPending: key(a.handoffPending) }),
    ...(a.tryLog === undefined ? {} : { tryLog: a.tryLog.map((r) => ({ ...r, stage: stage(r.stage), transition: key(r.transition) })) }),
    ...(a.freeSessionStage === undefined ? {} : { freeSessionStage: stage(a.freeSessionStage) }),
    ...(a.commands === undefined ? {} : { commands: { ...a.commands, stage: stage(a.commands.stage) } }),
    ...(a.ci === undefined ? {} : { ci: { ...a.ci, stage: stage(a.ci.stage) } }),
    ...(a.wait === undefined ? {} : { wait: { ...a.wait, stage: stage(a.wait.stage) } }), // #1181
    ...(a.evaluate === undefined ? {} : { evaluate: { ...a.evaluate, stage: stage(a.evaluate.stage) } }), // #877
    ...(a.checkpoints === undefined ? {} : { checkpoints: a.checkpoints.map((c) => ({ ...c, stage: stage(c.stage) })) }),
    ...(a.stageGone === undefined ? {} : { stageGone: stage(a.stageGone) }),
  };
}

// #617: a part keeps the name its stage had when deleted (a record is history); a renamed one follows the rename
const renamedUsage = (usage: TaskUsage, stage: Rename): TaskUsage =>
  ({ ...usage, parts: usage.parts.map((p) => (p.stage === undefined ? p : { ...p, stage: stage(p.stage) })) });

// #1315: who wrote each document; one written with no known stage has none to rename
const renamedDocuments = (documents: NonNullable<ActivityRecord['documents']>, stage: Rename): ActivityRecord['documents'] =>
  Object.fromEntries(Object.entries(documents).map(([kind, write]) => [kind, write.stage === undefined ? write : { ...write, stage: stage(write.stage) }]));

const renamedRecord = (r: ActivityRecord, stage: Rename): ActivityRecord => ({
  ...r, sessions: r.sessions.map((s) => ({ ...s, stages: s.stages.map(stage) })), ...(r.stageRuns === undefined ? {} : { stageRuns: keysRenamed(r.stageRuns, stage) }),
  ...(r.usage === undefined ? {} : { usage: renamedUsage(r.usage, stage) }),
  ...(r.documents === undefined ? {} : { documents: renamedDocuments(r.documents, stage) }),
});

/** The state with every stage name and transitionKey under `renames` (old → new), applied once per value; the same object when no value
 * changes. */
export function renameStages(state: State, renames: Record<string, string>): State {
  if (Object.keys(renames).length === 0) return state;
  const stage: Rename = (name) => (Object.hasOwn(renames, name) ? renames[name] : name);
  const key: Rename = (k) => rekeyed(k, stage);
  const renamedStage = (s: Stage): Stage => ({ ...s, name: stage(s.name) });
  const renamedTransition = (t: Transition): Transition => ({ ...t, from: stage(t.from), to: stage(t.to) });
  const next: State = {
    ...state,
    flows: state.flows.map((f) => ({ ...f, stages: f.stages.map(renamedStage), transitions: f.transitions.map(renamedTransition) })), // #564: never an old name in a flow
    stages: state.stages.map(renamedStage),
    transitions: state.transitions.map(renamedTransition),
    tasks: state.tasks.map((t) => renamedTask(t, stage, key)),
    activities: state.activities.map((a) => renamedActivity(a, stage, key)),
    activityRecords: state.activityRecords.map((r) => renamedRecord(r, stage)),
    workers: state.workers.map((w) => (w.stage === undefined ? w : { ...w, stage: stage(w.stage) })), // #617: a running worker's next fold lands on the renamed part
    usageRules: state.usageRules.map((r) => (r.stage === undefined ? r : { ...r, stage: stage(r.stage) })),
    ...(state.slept === undefined ? {} : { slept: state.slept.map((s) => (s.stage === undefined ? s : { ...s, stage: stage(s.stage) })) }),
  };
  // ponytail: one structural compare per save hands back the same object when no held value is renamed; per-field identity if saves get hot
  return JSON.stringify(next) === JSON.stringify(state) ? state : next;
}
