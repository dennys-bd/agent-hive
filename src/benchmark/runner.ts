// The benchmark's runner (#472), one per Hive, created in server.ts beside the evaluator. Per live experiment: an AbortController, the sleep
// gate and the live runs (its RunContext), and the deadline; the wakeAt timers apart. A cancel (#1122) aborts one loop and stops its runs;
// nothing survives the Hive: a Quit aborts every loop, and the boot guard (#458) leaves what ran interrupted for `run` to resume.
import { setTimeout as delay } from 'node:timers/promises';
import { experimentDir } from '../benchmark-guards.js';
import type { Logger } from '../log.js';
import type { BenchmarkEvent, Config, Experiment, State } from '../types.js';
import { capReached } from './cap.js';
import { untilDeadline } from './deadline.js';
import { ABORT_WAIT_MS, type BenchEvaluator } from './evaluate-service.js';
import { execRun, type Run, serialGit } from './exec.js';
import { type LockDeps, releaseLock, takeLock } from './run-lock.js';
import { blindnessLeak, blindnessMessage, stopNested } from './run-home.js';
import { realIo, type RunIo } from './runner-io.js';
import { endRun, type LiveRun, type RunContext, startRun, watchOne } from './runner-run.js';
import { createGate, currentRound, deadlineEvents, interruptedEvents, sleepDaemon, untilAwake, type WakeDeadline, wakeDaemon, wokenEvents } from './runner-sleep.js';
import { missingRuns, runExperiment, type SchedulerDeps } from './scheduler.js';

export type StartAnswer = 'started' | 'live' | 'locked';
export interface BenchRunner {
  run(id: string): Promise<StartAnswer>; // takes the lock and starts the loop in the background
  sleep(id: string, reason: string, wakeAt?: string): Promise<void>;
  wake(id: string, deadline?: WakeDeadline): Promise<void>;
  cancel(id: string): Promise<void>; // #1122: a running or sleeping experiment ended for good, its live runs stopped; anything else is left as it is
  isLive(id: string): boolean;
  blindness(experiment: Experiment): Promise<string | undefined>; // blindnessMessage of the first leak across the arms missingRuns names
  abortAll(): Promise<void>; // a Quit: every loop aborted (its daemons stop through bootRun's signal), bounded wait
}
export interface BenchRunnerDeps {
  latest(): State | undefined; config(): Config | undefined; dispatch(event: BenchmarkEvent): Promise<unknown>;
  hiveDir: string; evaluator: Pick<BenchEvaluator, 'evaluate'>; log: Pick<Logger, 'info' | 'warn'>; now(): Date;
  exec?: Run; // serialized here: the runs of a round prepare on one clone at once (prepareRun's note)
  io?: Partial<RunIo>; // tests' seam
  schedule?(ms: number, wake: () => void): () => void; // tests' seam: the wakeAt timer, answering its cancel
  lock?: LockDeps; // tests' seam
  abortWaitMs?: number; // tests' seam
}

interface LiveExperiment { ctx: RunContext; controller: AbortController; deadline: Date | undefined; done: Promise<void> }
interface Runtime {
  deps: BenchRunnerDeps; io: RunIo; live: Map<string, LiveExperiment>; timers: Map<string, () => void>; waking: Map<string, Promise<void>>;
  cancelling: Map<string, Promise<void>>; closing: boolean;
}

const experimentOf = (rt: Runtime, id: string): Experiment | undefined => rt.deps.latest()?.benchmark.experiments.find((e) => e.id === id);
const deadlineOf = (experiment: Experiment, now: Date): Date | undefined => (experiment.pace.until === undefined ? undefined : untilDeadline(now, experiment.pace.until));
const dispatchAll = async (rt: Runtime, events: readonly BenchmarkEvent[]): Promise<void> => { for (const event of events) await rt.deps.dispatch(event); };

// `absent` and finish-round keep the deadline the loop took (decomposition: "absent = keep the deadline"); a new until is the next HH:MM
function nextDeadline(current: Date | undefined, deadline: WakeDeadline | undefined, at: Date): Date | undefined {
  if (deadline === 'none') return undefined;
  if (typeof deadline === 'object') return untilDeadline(at, deadline.until);
  return current;
}

function contextOf(rt: Runtime, experiment: Experiment, controller: AbortController): RunContext {
  let ready: Promise<void> | undefined;
  return {
    id: experiment.id, nested: stopNested(rt.deps.config(), experiment), hiveDir: rt.deps.hiveDir, signal: controller.signal, io: rt.io, gate: createGate(),
    latest: () => experimentOf(rt, experiment.id), dispatch: rt.deps.dispatch, now: rt.deps.now, log: (line) => rt.deps.log.info(line),
    // once per loop, shared by a round's arms; a failure is each arm's error run, and the next round prepares again
    ready: () => (ready ??= rt.io.prepareExperiment(experiment).catch((err: unknown) => { ready = undefined; throw err; })),
    handles: new Map(), watched: new Map(), tokensAt: new Map(), progress: new Map(), heldMs: new Map(),
  };
}

function schedulerDeps(rt: Runtime, entry: LiveExperiment): SchedulerDeps<LiveRun> {
  const { ctx } = entry;
  return {
    latest: ctx.latest, dispatch: ctx.dispatch, now: ctx.now, log: ctx.log, signal: ctx.signal,
    deadline: () => rt.live.get(ctx.id)?.deadline,
    capReached: () => { const experiment = ctx.latest(); return experiment !== undefined && capReached(experiment, rt.deps.latest()?.rateLimits, ctx.now().getTime()); },
    awake: () => untilAwake(ctx.gate, ctx.signal),
    startRun: (experiment, arm, round) => startRun(ctx, experiment, arm, round),
    watch: (handle) => watchOne(ctx, handle),
    endRun: (handle, end) => endRun(ctx, handle, end),
    evaluate: (tokens) => rt.deps.evaluator.evaluate(ctx.id, tokens, true),
    report: async () => { const experiment = ctx.latest(); if (experiment !== undefined) await rt.io.report(experiment); },
  };
}

// What the boot guard does (#458) when the loop itself fails: its runs stop, the unfinished ones interrupted, the experiment done
async function failLoop(rt: Runtime, entry: LiveExperiment): Promise<void> {
  entry.controller.abort();
  const experiment = experimentOf(rt, entry.ctx.id);
  if (experiment === undefined) return;
  await dispatchAll(rt, interruptedEvents(experiment));
  await rt.deps.dispatch({ type: 'benchmarkFinished', id: entry.ctx.id });
}

async function loop(rt: Runtime, entry: LiveExperiment): Promise<void> {
  const { id } = entry.ctx;
  try {
    await runExperiment(id, schedulerDeps(rt, entry));
  } catch {
    rt.deps.log.warn(`benchmark ${id}: the loop failed`); // no message: it can carry a path or git's words
    if (!entry.controller.signal.aborted) await failLoop(rt, entry).catch(() => undefined);
  } finally {
    // the lock goes first: a run that reads this experiment not live must find the lock free
    await releaseLock(experimentDir(rt.deps.hiveDir, id)).catch(() => undefined);
    rt.live.delete(id);
  }
}

async function start(rt: Runtime, id: string): Promise<StartAnswer> {
  if (rt.live.has(id)) return 'live';
  const experiment = experimentOf(rt, id);
  // #1122: a cancelled experiment never runs again, nor one being cancelled (a wake in flight resumes nothing the cancel then has to end)
  if (rt.closing || experiment === undefined || experiment.status === 'cancelled' || rt.cancelling.has(id)) return 'locked';
  const controller = new AbortController();
  const pending: LiveExperiment = { ctx: contextOf(rt, experiment, controller), controller, deadline: undefined, done: Promise.resolve() };
  rt.live.set(id, pending); // before the lock's await: a second click already reads live
  // an I/O error rejects (the route answers 500): it is not another Hive running
  const taken = await takeLock(experimentDir(rt.deps.hiveDir, id), rt.deps.lock).catch((err: unknown) => { rt.live.delete(id); throw err; });
  if (!taken) {
    rt.live.delete(id);
    return 'locked';
  }
  const entry: LiveExperiment = { ...pending, deadline: deadlineOf(experiment, rt.deps.now()) };
  rt.live.set(id, { ...entry, done: loop(rt, entry) });
  return 'started';
}

const realSchedule = (ms: number, wake: () => void): (() => void) => {
  const timer = setTimeout(wake, ms);
  timer.unref(); // a pending wake never keeps the Hive from quitting; a restart drops it (spec "Sleep")
  return () => clearTimeout(timer);
};

function scheduleWake(rt: Runtime, id: string, wakeAt: string): void {
  rt.timers.get(id)?.();
  const now = rt.deps.now();
  const cancel = (rt.deps.schedule ?? realSchedule)(untilDeadline(now, wakeAt).getTime() - now.getTime(), () => {
    rt.timers.delete(id);
    void wake(rt, id).catch(() => rt.deps.log.warn(`benchmark ${id}: the scheduled wake failed`));
  });
  rt.timers.set(id, cancel);
}

async function sleepRun(rt: Runtime, id: string, run: LiveRun): Promise<void> {
  if (run.client === undefined) return;
  try {
    await sleepDaemon(run.client);
  } catch {
    rt.deps.log.warn(`benchmark ${id} ${run.token}: the daemon did not answer the sleep`);
  }
}

async function sleep(rt: Runtime, id: string, reason: string, wakeAt?: string): Promise<void> {
  const experiment = experimentOf(rt, id);
  if (experiment === undefined) return;
  const entry = rt.live.get(id);
  // already asleep (a double click, or one racing the other): a second sleep would record a second span. The gate is closed before the first await
  if (experiment.status === 'sleeping' || entry?.ctx.gate.isClosed()) return;
  entry?.ctx.gate.close(); // before the dispatch: no watch reads a session the sleep is stopping
  try {
    await rt.deps.dispatch({ type: 'benchmarkSlept', id, sleep: { round: currentRound(experiment), at: rt.deps.now().toISOString(), reason } });
  } catch (err) {
    entry?.ctx.gate.open(); // the experiment is not asleep: nothing else would reopen the gate
    throw err;
  }
  await Promise.all([...(entry?.ctx.handles.values() ?? [])].map((run) => sleepRun(rt, id, run)));
  if (wakeAt !== undefined) scheduleWake(rt, id, wakeAt);
}

// A run whose daemon does not answer the wake is rerun with a new token (the boot guard's rule): its watch ends aborted, so its round
// still owes it and the scheduler boots it again once the round's other runs ended
async function interrupt(rt: Runtime, entry: LiveExperiment, run: LiveRun): Promise<void> {
  rt.deps.log.warn(`benchmark ${entry.ctx.id} ${run.token}: the daemon did not answer the wake, interrupted`);
  entry.ctx.handles.delete(run.token);
  await rt.deps.dispatch({ type: 'benchmarkRunChanged', id: entry.ctx.id, token: run.token, patch: { status: 'interrupted' } });
  run.controller.abort();
  if (run.running !== undefined) await rt.io.stop(run.running, entry.ctx.nested).catch(() => undefined);
}

async function wakeRuns(rt: Runtime, entry: LiveExperiment): Promise<void> {
  await Promise.all([...entry.ctx.handles.values()].map(async (run) => {
    try {
      if (run.client !== undefined) await wakeDaemon(run.client);
    } catch {
      await interrupt(rt, entry, run);
    }
  }));
}

async function resume(rt: Runtime, id: string): Promise<void> {
  const answer = await start(rt, id);
  if (answer === 'started') return;
  rt.deps.log.warn(`benchmark ${id}: woken but not resumed (${answer})`);
  // live: its loop is running, it is not finished; cancelling: the cancel ends it, and a finish now would make it done instead
  if (answer === 'live' || rt.cancelling.has(id)) return;
  await rt.deps.dispatch({ type: 'benchmarkFinished', id });
}

// One wake at a time per experiment: a second click, or the wakeAt timer racing a manual wake, gets the first one's promise
function wake(rt: Runtime, id: string, deadline?: WakeDeadline): Promise<void> {
  const inflight = rt.waking.get(id);
  if (inflight !== undefined) return inflight;
  const woken = wakeOnce(rt, id, deadline).finally(() => rt.waking.delete(id));
  rt.waking.set(id, woken);
  return woken;
}

async function wakeOnce(rt: Runtime, id: string, deadline?: WakeDeadline): Promise<void> {
  rt.timers.get(id)?.();
  rt.timers.delete(id);
  const asleep = experimentOf(rt, id);
  if (asleep?.status !== 'sleeping') return; // a wakeAt timer that fires after a manual wake
  const entry = rt.live.get(id);
  try {
    await wakeSteps(rt, id, asleep, entry, deadline);
  } finally {
    entry?.ctx.gate.open(); // a dispatch that throws must not leave the live loop waiting for ever
  }
  if (entry === undefined) return resume(rt, id);
}

async function wakeSteps(rt: Runtime, id: string, asleep: Experiment, entry: LiveExperiment | undefined, deadline?: WakeDeadline): Promise<void> {
  // After a restart the sleep's daemons died with the Hive (#458 left it sleeping): every unfinished run is rerun
  if (entry === undefined) await dispatchAll(rt, interruptedEvents(asleep));
  await dispatchAll(rt, wokenEvents(experimentOf(rt, id) ?? asleep, rt.deps.now()));
  if (entry !== undefined) await wakeRuns(rt, entry);
  await dispatchAll(rt, deadlineEvents(experimentOf(rt, id) ?? asleep, deadline));
  const current = rt.live.get(id);
  if (current !== undefined) rt.live.set(id, { ...current, deadline: nextDeadline(current.deadline, deadline, rt.deps.now()) });
}

async function blindness(rt: Runtime, experiment: Experiment): Promise<string | undefined> {
  const armIds = new Set(missingRuns(experiment).map((m) => m.armId));
  for (const arm of experiment.arms.filter((a) => armIds.has(a.id))) {
    try {
      const leak = await blindnessLeak(experiment, arm, { hiveDir: rt.deps.hiveDir });
      if (leak !== undefined) return blindnessMessage(leak);
    } catch {
      rt.deps.log.warn(`benchmark ${experiment.id}: the blindness check could not read arm ${arm.id}; prepareRun checks again`);
    }
  }
  return undefined;
}

// A stop that fails must not keep the others from running nor the cancel from answering; the line is fixed, an error can carry a path
async function stopLive(rt: Runtime, id: string, run: LiveRun, nested: readonly string[]): Promise<void> {
  if (run.running === undefined) return;
  try {
    await rt.io.stop(run.running, nested);
  } catch {
    rt.deps.log.warn(`benchmark ${id} ${run.token}: the stop failed`);
  }
}

// true when the wait ran out: a Quit and a cancel bound their wait for the loops the same way
async function outlasted(rt: Runtime, loops: readonly Promise<void>[]): Promise<boolean> {
  const timer = new AbortController();
  const timedOut = delay(rt.deps.abortWaitMs ?? ABORT_WAIT_MS, true, { signal: timer.signal }).catch(() => false);
  const settled = Promise.allSettled(loops).then(() => false);
  const isLate = await Promise.race([settled, timedOut]);
  timer.abort();
  return isLate;
}

// One cancel at a time per experiment, as wake: a second click gets the first one's promise; start and resume read the map too
function cancel(rt: Runtime, id: string): Promise<void> {
  const inflight = rt.cancelling.get(id);
  if (inflight !== undefined) return inflight;
  const ended = cancelOnce(rt, id).finally(() => rt.cancelling.delete(id));
  rt.cancelling.set(id, ended);
  return ended;
}

async function cancelOnce(rt: Runtime, id: string): Promise<void> {
  rt.timers.get(id)?.();
  rt.timers.delete(id);
  // a wake that passed its sleeping check finishes first; its resume reads rt.cancelling and starts no loop
  await rt.waking.get(id)?.catch(() => undefined);
  const experiment = experimentOf(rt, id);
  if (experiment?.status !== 'running' && experiment?.status !== 'sleeping') return;
  // before any stop: from here the reducer drops every late event of the loop that would set it running or done again
  await rt.deps.dispatch({ type: 'benchmarkCancelled', id });
  const entry = rt.live.get(id);
  if (entry === undefined) return; // a sleep a restart left: its daemons died with the Hive, nothing to stop
  entry.controller.abort(); // the watches end aborted, so no run ends twice; a boot in flight stops itself (startRun)
  entry.ctx.gate.open(); // a sleeping loop and its watches return
  // the abort alone takes the daemon down but leaves the worktrees: the stop a run's end does removes both. A watch that ended just before
  // the abort can still be in endRun, its handle not yet deleted, so that run is stopped twice; both stops swallow a failure, so it is harmless
  await Promise.all([...entry.ctx.handles.values()].map((run) => stopLive(rt, id, run, entry.ctx.nested)));
  if (await outlasted(rt, [entry.done])) rt.deps.log.warn(`benchmark ${id}: the loop did not stop in time`);
}

async function abortAll(rt: Runtime): Promise<void> {
  rt.closing = true;
  for (const cancelTimer of rt.timers.values()) cancelTimer();
  rt.timers.clear();
  const entries = [...rt.live.values()];
  for (const entry of entries) {
    entry.controller.abort(); // bootRun's listener stops each run's daemon
    entry.ctx.gate.open();
  }
  if (await outlasted(rt, entries.map((e) => e.done))) rt.deps.log.warn('benchmark runs did not stop in time'); // fixed line: no free text
}

export function createBenchRunner(deps: BenchRunnerDeps): BenchRunner {
  const exec = serialGit(deps.exec ?? execRun); // the runs of a round prepare on one clone at once
  const io: RunIo = { ...realIo({ hiveDir: deps.hiveDir, config: deps.config, exec, log: (line) => deps.log.info(line), now: deps.now }), ...deps.io };
  const rt: Runtime = { deps, io, live: new Map(), timers: new Map(), waking: new Map(), cancelling: new Map(), closing: false };
  return {
    run: (id) => start(rt, id), sleep: (id, reason, wakeAt) => sleep(rt, id, reason, wakeAt), wake: (id, deadline) => wake(rt, id, deadline),
    cancel: (id) => cancel(rt, id), isLive: (id) => rt.live.has(id), blindness: (experiment) => blindness(rt, experiment), abortAll: () => abortAll(rt),
  };
}
