// #1110: an experiment's clean up. What its finished runs left (their tasks' activities, sessions and transcripts) goes through each run's
// own Hive, as a person's forced delete activity would: the teardown runs where a worktree is still there, and the run's reducer forgets the
// activity. The experiment's own data (its state, the run branches, usage.sqlite, interventions, report.md) is never touched.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE } from '../config.js';
import { type DaemonAddress, ourDaemon } from '../daemon.js';
import type { Logger } from '../log.js';
import { isJsonObject } from '../state-guards.js';
import type { BenchRun, CleanExperimentAnswer, CleanExperimentScope, CleanFailure, CleanFailureCode, Experiment, ExperimentLeftover } from '../types.js';
import { bootRun, type RunningDaemon, stopRunDaemon } from './daemon.js';
import { createDaemonClient, type DaemonClient } from './daemon-client.js';
import { errorCode } from './drafts.js';
import { endedRuns, isEnded } from './pr-pick.js';
import { STATE_FILE } from './run-home.js';
import { freezeMarker } from './run-mode.js';

export type ReadText = (path: string) => Promise<string>;
type CleanClient = Pick<DaemonClient, 'payload' | 'deleteActivity'>;

export interface CleanDeps {
  /** The run window's (server-benchmark-run.ts): stops the frozen daemon it holds on this home first, and holds its opens off while work runs. */
  released<T>(home: string, work: () => Promise<T>): Promise<T>;
  log: Pick<Logger, 'error'>;
  read?: ReadText; // default readFile
  address?(home: string): Promise<DaemonAddress | undefined>; // default ourDaemon
  boot?(home: string): Promise<RunningDaemon>; // default bootRun
  stop?(daemon: RunningDaemon): Promise<void>; // default stopRunDaemon
  client?(daemon: RunningDaemon): CleanClient; // default createDaemonClient at the booted address
}

export interface TaskActivity { id: string; task?: string }

const firstTask = (records: readonly Record<string, unknown>[], id: string): string | undefined => {
  const ids = records.find((r) => r.id === id)?.taskIds;
  return Array.isArray(ids) && typeof ids[0] === 'string' ? ids[0] : undefined;
};

/** A run's task activities, each with its task's item id when its record names one, from state.json or the daemon's first /events frame.
 *  A local activity, an entry that is no activity and a state that is no object count as nothing: the file is the run's, read as data. */
export function taskActivities(state: unknown): TaskActivity[] {
  if (!isJsonObject(state) || !Array.isArray(state.activities)) return [];
  const records = Array.isArray(state.activityRecords) ? state.activityRecords.filter(isJsonObject) : [];
  return state.activities.flatMap((a): TaskActivity[] => {
    if (!isJsonObject(a) || a.kind !== 'task' || typeof a.id !== 'string') return [];
    const task = firstTask(records, a.id);
    return [task === undefined ? { id: a.id } : { id: a.id, task }];
  });
}

const readText: ReadText = (path) => readFile(path, 'utf8');

// A missing state.json is a run with nothing left. Any other failure is logged by its code and counted as nothing, so one broken home never
// hides the other runs' leftovers
async function heldBy(experiment: Experiment, run: BenchRun, deps: Pick<CleanDeps, 'read' | 'log'>): Promise<number> {
  try {
    return taskActivities(JSON.parse(await (deps.read ?? readText)(join(run.home, STATE_FILE)))).length;
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') deps.log.error(`benchmark ${experiment.id}: run ${run.token}'s ${STATE_FILE} unreadable (${errorCode(err)})`);
    return 0;
  }
}

/** GET …/leftovers (decision 10): the finished runs whose state.json still lists a task activity, in the experiment's run order. Read-only. */
export async function leftovers(experiment: Experiment, deps: Pick<CleanDeps, 'read' | 'log'>): Promise<ExperimentLeftover[]> {
  const counted = await Promise.all(endedRuns(experiment).map(async (run) => ({ token: run.token, activities: await heldBy(experiment, run, deps) })));
  return counted.filter((run) => run.activities > 0);
}

// A step's failure carries its code: the answer lists it, hive.log gets it with the error's words
class StepFailed extends Error {
  constructor(readonly code: CleanFailureCode, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

async function step<T>(code: CleanFailureCode, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw new StepFailed(code, err);
  }
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// The run's delete activity reads its scope from the config at boot (server.ts copies it into the state): the card's two switches replace the
// run's, its nonAutoTasks stays. cleanExperiment is written too, so a run home from before the key still parses. Temp file and rename, 0600
async function scopeRunConfig(home: string, scope: CleanExperimentScope, read: ReadText): Promise<void> {
  const path = join(home, CONFIG_FILE);
  const raw: unknown = JSON.parse(await read(path));
  if (!isJsonObject(raw)) throw new Error(`${CONFIG_FILE} is not an object`);
  const nonAutoTasks = isJsonObject(raw.deleteActivity) && raw.deleteActivity.nonAutoTasks === true;
  await writeFile(`${path}.tmp`, json({ ...raw, deleteActivity: { ...scope, nonAutoTasks }, cleanExperiment: scope }), { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

type Wired = Required<Omit<CleanDeps, 'released'>>;
const wired = (deps: CleanDeps): Wired => ({
  log: deps.log, read: deps.read ?? readText, address: deps.address ?? ourDaemon,
  boot: deps.boot ?? ((home) => bootRun(home)),
  stop: deps.stop ?? ((daemon) => stopRunDaemon(daemon)),
  client: deps.client ?? ((daemon) => createDaemonClient(daemon.home, { address: () => daemon.address })),
});

// One task at a time: each delete runs git in the run's clone. A refused one is logged and listed, and the next goes on (decision 8)
async function deleteEach(id: string, token: string, client: CleanClient, log: Wired['log']): Promise<CleanFailure[]> {
  // A daemon whose config did not parse boots in setup mode with no activities: that run was never read, not found clean
  const activities = taskActivities(await step('read', async () => {
    const payload = await client.payload();
    if (!Array.isArray(payload.activities)) throw new Error('the daemon is not configured');
    return payload;
  }));
  let failed: CleanFailure[] = [];
  for (const activity of activities) {
    try {
      await client.deleteActivity(activity.id);
    } catch (err) {
      log.error(`benchmark ${id}: cleanup of run ${token} task ${activity.task ?? activity.id}: delete (${err instanceof Error ? err.message : String(err)})`);
      failed = [...failed, { token, ...(activity.task === undefined ? {} : { task: activity.task }), code: 'delete' }];
    }
  }
  return failed;
}

// Decision 6: a daemon already up on the home read its scope at its own boot, so it is not this cleanup's to drive: the run fails as live.
// Otherwise the config gets the scope, the marker says frozen (no worker starts, the run branch stays as evaluated), the daemon boots, every
// task activity is force-deleted, and the daemon stops whatever happened
async function cleanRun(id: string, run: BenchRun, scope: CleanExperimentScope, w: Wired): Promise<CleanFailure[]> {
  if ((await w.address(run.home)) !== undefined) throw new StepFailed('live', 'a daemon already answers on this home');
  await step('config', () => scopeRunConfig(run.home, scope, w.read));
  await step('config', () => freezeMarker(run.home));
  const daemon = await step('boot', () => w.boot(run.home));
  try {
    return await deleteEach(id, run.token, w.client(daemon), w.log);
  } finally {
    await w.stop(daemon);
  }
}

// Decision 7: inside the run window's queue, which first releases a daemon it holds on this run
async function cleanOne(id: string, run: BenchRun, scope: CleanExperimentScope, deps: CleanDeps, w: Wired): Promise<CleanFailure[]> {
  try {
    return await deps.released(run.home, () => cleanRun(id, run, scope, w));
  } catch (err) {
    const code = err instanceof StepFailed ? err.code : 'unexpected';
    w.log.error(`benchmark ${id}: cleanup of run ${run.token}: ${code} (${err instanceof Error ? err.message : String(err)})`);
    return [{ token: run.token, code }];
  }
}

/** POST …/clean (decisions 5-8): every finished run that still holds a task activity, one at a time in the experiment's run order. A run in
 *  progress is skipped; a failure on one task or one run is listed and the rest goes on. The experiment itself is only read. */
export async function cleanExperiment(experiment: Experiment, scope: CleanExperimentScope, deps: CleanDeps): Promise<CleanExperimentAnswer> {
  const w = wired(deps);
  const held = new Set((await leftovers(experiment, w)).map((run) => run.token));
  const runs = experiment.rounds.flatMap((round) => round.runs);
  let answer: CleanExperimentAnswer = { cleaned: [], skipped: runs.filter((run) => !isEnded(run)).map((run) => run.token), failed: [] };
  for (const run of runs.filter((r) => held.has(r.token))) {
    const failed = await cleanOne(experiment.id, run, scope, deps, w);
    answer = failed.length === 0 ? { ...answer, cleaned: [...answer.cleaned, run.token] } : { ...answer, failed: [...answer.failed, ...failed] };
  }
  return answer;
}
