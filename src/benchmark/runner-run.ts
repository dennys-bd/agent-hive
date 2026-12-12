// One benchmark run inside the runner (#472): prepare and boot (startRun), the watch with its progress and slept time (watchOne), its end
// (endRun: metrics, interventions, the two dispatches, then the stop). Every I/O is RunIo's.
import { setTimeout as delay } from 'node:timers/promises';
import { runHome } from '../benchmark-guards.js';
import type { Arm, BenchmarkEvent, BenchRun, BenchRunPatch, BenchRunStatus, Experiment } from '../types.js';
import { mergeArm, watchTasks } from './arm-config.js';
import { mergedInterventions } from './auto-approve.js';
import type { DaemonClient } from './daemon-client.js';
import type { RunningRun } from './daemon.js';
import { runBranch } from './git.js';
import { noMetrics, runMetrics } from './metrics.js';
import { totalTokens } from './prices.js';
import { newToken } from './run-home.js';
import type { RunIo } from './runner-io.js';
import { gatedClient, type SleepGate, sleptSoFar, untilAwake } from './runner-sleep.js';
import type { RunHandle } from './scheduler.js';
import { type Progress, startWatch, type WatchEnd, type WatchState } from './watcher.js';

export const TOKENS_EVERY_MS = 60_000; // a running run's tokens, for the cap: read at most once a minute
const ENDED: readonly BenchRunStatus[] = ['done', 'timeout', 'error', 'interrupted']; // interrupted: a wake found the daemon gone; only a new run replaces it
const NO_DIFF = { files: 0, insertions: 0, deletions: 0 };

export interface LiveRun extends RunHandle {
  armId: string; round: number; home: string; startedAt: string; controller: AbortController; // the run's own abort: a wake found its daemon gone
  running?: RunningRun; client?: DaemonClient; // absent when prepare or boot failed
}
export interface RunContext {
  id: string; nested: readonly string[]; hiveDir: string; signal: AbortSignal; io: RunIo; gate: SleepGate; // nested: stopNested's, for the stop
  latest(): Experiment | undefined; dispatch(event: BenchmarkEvent): Promise<unknown>; now(): Date; log(line: string): void;
  ready(): Promise<void>; // prepareExperiment once per loop, shared by a round's arms
  handles: Map<string, LiveRun>; watched: Map<string, WatchState>; tokensAt: Map<string, number>;
  progress: Map<string, Promise<void>>; // each run's last progress dispatch, in flight: endRun waits for it so none lands after the end
  heldMs: Map<string, number>; // #1151: each run's held time as its watch ended, for the run's measured time
}

// A first line only: an error from git or a boot names paths, never a prompt (spec "A run that fails to prepare or boot")
const firstLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0] ?? '';
const runOf = (experiment: Experiment | undefined, token: string): BenchRun | undefined => experiment?.rounds.flatMap((r) => r.runs).find((r) => r.token === token);
const runLog = (ctx: RunContext, token: string) => (line: string): void => ctx.log(`benchmark ${ctx.id} ${token}: ${line}`);

// The sleep holds a prepared run before its start: benchmarkRunStarted sets the experiment running, which a sleeping one must not read
async function started(ctx: RunContext, run: BenchRun, controller: AbortController, failed?: string): Promise<LiveRun> {
  await untilAwake(ctx.gate, ctx.signal);
  ctx.signal.throwIfAborted();
  const startedAt = ctx.now().toISOString();
  await ctx.dispatch({ type: 'benchmarkRunStarted', id: ctx.id, run: { ...run, status: 'running', startedAt } });
  runLog(ctx, run.token)(`round ${run.round} started`);
  return { token: run.token, armId: run.armId, round: run.round, home: run.home, startedAt, controller, ...(failed === undefined ? {} : { failed }) };
}

// A run prepareRun never gave a token still gets one, so its round records it as an error run (the harness's failure record)
function unprepared(ctx: RunContext, experiment: Experiment, arm: Arm, round: number): BenchRun {
  const token = newToken(Math.random, new Set(experiment.rounds.flatMap((r) => r.runs.map((x) => x.token))));
  return {
    token, armId: arm.id, round, status: 'queued', home: runHome(ctx.hiveDir, experiment.id, token), branch: runBranch(token),
    sleptMs: 0, delivered: 0, total: mergeArm(experiment.base, arm.overrides).tasks.length, interventions: [],
  };
}

export async function startRun(ctx: RunContext, experiment: Experiment, arm: Arm, round: number): Promise<LiveRun> {
  const controller = new AbortController();
  let prepared: BenchRun;
  try {
    await ctx.ready();
    prepared = await ctx.io.prepareRun(experiment, arm, round);
  } catch (err) {
    return started(ctx, unprepared(ctx, experiment, arm, round), controller, firstLine(err));
  }
  const handle = await started(ctx, prepared, controller);
  try {
    const daemon = await ctx.io.boot(handle.home, AbortSignal.any([ctx.signal, controller.signal]));
    const running: RunningRun = { daemon, token: handle.token };
    // #1122: the boot's abort listener comes after the boot, so a cancel or a Quit that landed during it stopped nothing here: this run is
    // stopped now, out of ctx.handles so no one stops it twice, and its round records nothing more (oneRun reads the aborted signal)
    if (ctx.signal.aborted) {
      await ctx.io.stop(running, ctx.nested).catch(() => runLog(ctx, handle.token)('stop failed'));
      return { ...handle, failed: 'aborted' };
    }
    const live: LiveRun = { ...handle, running, client: ctx.io.client(handle.home) };
    ctx.handles.set(live.token, live);
    return live;
  } catch (err) {
    return { ...handle, failed: firstLine(err) };
  }
}

async function reportProgress(ctx: RunContext, handle: LiveRun, progress: Progress): Promise<void> {
  if (ctx.latest()?.status === 'sleeping') return; // the sleep's status stays until the wake
  if (ENDED.includes(runOf(ctx.latest(), handle.token)?.status ?? 'queued')) return; // a late progress must not reopen an ended or interrupted run
  const status: BenchRunStatus = progress.waiting ? 'waiting' : 'running';
  // #465: the per-task states ride in the same patch, so the bar and the count never disagree
  const patch: BenchRunPatch = { delivered: progress.delivered, total: progress.total, status, progress: progress.tasks.map((t) => t.state) };
  await ctx.dispatch({ type: 'benchmarkRunChanged', id: ctx.id, token: handle.token, patch });
  const at = ctx.now().getTime();
  if (at - (ctx.tokensAt.get(handle.token) ?? Number.NEGATIVE_INFINITY) < TOKENS_EVERY_MS) return;
  ctx.tokensAt.set(handle.token, at);
  const tokens = totalTokens(await ctx.io.stageUsage(handle.home));
  // BenchRun.metrics is the one place the cap reads; the run's end replaces this with runMetrics
  const metrics = runOf(ctx.latest(), handle.token)?.metrics ?? noMetrics();
  await ctx.dispatch({ type: 'benchmarkRunChanged', id: ctx.id, token: handle.token, patch: { metrics: { ...metrics, tokens } } });
}

// The dispatches of one run land in the order the watch saw them
function chained(ctx: RunContext, token: string, step: () => Promise<unknown>, failed: () => void): void {
  const next = (ctx.progress.get(token) ?? Promise.resolve()).then(step).then(() => undefined, failed);
  ctx.progress.set(token, next);
}

export async function watchOne(ctx: RunContext, handle: LiveRun): Promise<WatchEnd> {
  const experiment = ctx.latest();
  const arm = experiment?.arms.find((a) => a.id === handle.armId);
  if (experiment === undefined || arm === undefined || handle.client === undefined) return { outcome: 'error', reason: 'the experiment or its arm is gone' };
  const signal = AbortSignal.any([ctx.signal, handle.controller.signal]);
  const log = runLog(ctx, handle.token);
  const setup = mergeArm(experiment.base, arm.overrides);
  const result = await ctx.io.watch(handle.token, watchTasks(setup.tasks), {
    client: gatedClient(handle.client, ctx.gate, signal), now: ctx.now, sleep: (ms) => delay(ms), log, signal,
    timeoutMs: experiment.pace.runTimeoutMs, sleptMs: () => sleptSoFar(ctx.latest(), handle.token, ctx.now()),
    // #1090: the gates a person keeps, and where a decomposition's tree starts when its goal suggests no entry (run-home.ts's first stage)
    manualStages: setup.flow.stages.filter((s) => s.manualApproval === true).map((s) => s.name), entryStage: setup.flow.entry ?? setup.flow.stages[0].name,
    onProgress: (progress) => chained(ctx, handle.token, () => reportProgress(ctx, handle, progress), () => log('progress not recorded')),
    // #475: the live count; the run's end reads interventions.json again (measured)
    onInterventions: (interventions) => chained(ctx, handle.token, () => ctx.dispatch({ type: 'benchmarkRunChanged', id: ctx.id, token: handle.token, patch: { interventions } }), () => log('interventions not recorded')),
    // #1151: one patch per change of the holding rule; heldBy undefined ends the hold, and the reducer drops the key
    onHeld: (held) => chained(ctx, handle.token, () => ctx.dispatch({ type: 'benchmarkRunChanged', id: ctx.id, token: handle.token, patch: { heldMs: held.heldMs, heldBy: held.heldBy } }), () => log('hold not recorded')),
  });
  ctx.watched.set(handle.token, result.watch);
  ctx.heldMs.set(handle.token, result.heldMs);
  return result.end;
}

async function measured(ctx: RunContext, handle: LiveRun, at: string): Promise<BenchRunPatch> {
  const log = runLog(ctx, handle.token);
  try {
    const run = runOf(ctx.latest(), handle.token);
    // the live State while the daemon answers; its saved state.json once it does not
    const state = await (handle.client === undefined ? ctx.io.savedState(handle.home) : handle.client.state().catch(() => ctx.io.savedState(handle.home)));
    const diff = await ctx.io.diff(handle.home, run?.branch ?? runBranch(handle.token)).catch(() => { log('diff unread, counted as none'); return NO_DIFF; });
    const heldMs = ctx.heldMs.get(handle.token) ?? 0;
    const { metrics, unpriced } = runMetrics({
      startedAt: handle.startedAt, endedAt: at, sleptMs: run?.sleptMs ?? 0, heldMs, watch: ctx.watched.get(handle.token) ?? startWatch([]),
      state, diff, usage: await ctx.io.stageUsage(handle.home),
    });
    if (unpriced.length > 0) log(`no price for ${unpriced.join(', ')}`);
    // #1090: interventions.json holds only a person's; the run's own presses live in the watch
    const interventions = mergedInterventions(await ctx.io.interventions(handle.home, log), ctx.watched.get(handle.token)?.pressed ?? []);
    // #1151: the end closes any hold, so an ended run names no rule
    return { metrics, interventions, heldMs, heldBy: undefined, ...(unpriced.length > 0 ? { unpriced } : {}) };
  } catch {
    // a read that fails must not keep the run from ending: the log line is fixed, an error can carry a path
    log('metrics unread, counted as none');
    return { metrics: noMetrics(), interventions: [], heldBy: undefined };
  }
}

/** Spec "A run's end": metrics in state before the run reads as ended, then the stop. aborted (a Quit, a wake that found it gone): nothing.
 *  The stop runs whatever the dispatches do, so a daemon is never left behind. */
export async function endRun(ctx: RunContext, handle: LiveRun, end: WatchEnd): Promise<void> {
  if (end.outcome === 'aborted') return;
  try {
    await ctx.progress.get(handle.token);
    // a wake interrupted this run while its watch ended: an end now would overwrite that (the stop below still runs)
    if (runOf(ctx.latest(), handle.token)?.status === 'interrupted') return;
    const at = ctx.now().toISOString();
    const patch: BenchRunPatch = handle.failed === undefined ? await measured(ctx, handle, at) : { metrics: noMetrics(), heldBy: undefined };
    await ctx.dispatch({ type: 'benchmarkRunChanged', id: ctx.id, token: handle.token, patch });
    await ctx.dispatch({ type: 'benchmarkRunEnded', id: ctx.id, token: handle.token, status: end.outcome, at, ...(end.outcome === 'error' ? { reason: end.reason } : {}) });
  } finally {
    ctx.handles.delete(handle.token);
    ctx.progress.delete(handle.token);
    if (handle.running !== undefined) await ctx.io.stop(handle.running, ctx.nested).catch(() => runLog(ctx, handle.token)('stop failed'));
  }
}
