import { test } from 'node:test';
import assert from 'node:assert/strict';
import { benchmarkReduce } from '../../src/benchmark-reducer.js';
import { noMetrics } from '../../src/benchmark/metrics.js';
import { endRun, type LiveRun, type RunContext, startRun, TOKENS_EVERY_MS, watchOne } from '../../src/benchmark/runner-run.js';
import { createGate } from '../../src/benchmark/runner-sleep.js';
import type { StageUsage } from '../../src/benchmark/prices.js';
import { startWatch } from '../../src/benchmark/watcher.js';
import type { BenchmarkEvent, Experiment, Intervention, UsageRule } from '../../src/types.js';
import { experiment, fakeChild, run, SETUP, SETUP_FLOW, snap, stateWith, stubClient, stubIo, until } from './fixtures.js';

const AT = '2026-10-22T22:00:00.000Z';
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function context(exp: Experiment, o: { stageUsage?: StageUsage[]; failReads?: boolean } = {}) {
  let state = stateWith(exp);
  let now = Date.parse(AT);
  const events: BenchmarkEvent[] = [];
  const lines: string[] = [];
  const rig = stubIo('/hive', o);
  if (o.failReads) rig.io.stageUsage = async () => { throw new Error('unreadable'); };
  const latest = (): Experiment | undefined => state.benchmark.experiments.find((e) => e.id === 'exp-1');
  const ctx: RunContext = {
    id: 'exp-1', nested: [], hiveDir: '/hive', signal: new AbortController().signal, io: rig.io, gate: createGate(), latest,
    dispatch: async (event) => { events.push(event); state = benchmarkReduce(state, event); },
    now: () => new Date(now), log: (line) => lines.push(line), ready: async () => undefined,
    handles: new Map(), watched: new Map(), tokensAt: new Map(), progress: new Map(), heldMs: new Map(),
  };
  return { ctx, rig, events, lines, latest, advance: (ms: number) => { now += ms; } };
}

const liveRun = (token: string): LiveRun => {
  const home = `/hive/benchmark/exp-1/runs/${token}`;
  return {
    token, armId: 'a1', round: 1, home, startedAt: AT, controller: new AbortController(), client: stubClient(snap([])),
    running: { token, daemon: { home, address: { port: 1, secret: 's' }, child: fakeChild().child } },
  };
};

test('endRun reads the metrics (unpriced kept and logged) and the interventions, dispatches them, then the end, then stops the run; an aborted end does nothing (#472)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1', { sleptMs: 1_000 })] }] }), { stageUsage: [{ taskId: 'local:1', stage: 'Build', byModel: { mystery: { input: 5, output: 0, cache_write: 0, cache_read: 0 } } }] });
  const live = liveRun('tok1');
  await endRun(c.ctx, live, { outcome: 'aborted' });
  assert.deepEqual([c.events, c.rig.calls], [[], []]);
  c.advance(600_000);
  await endRun(c.ctx, live, { outcome: 'error', reason: 'MON-1: its Build run ended without hive_done' });
  const [changed, ended] = c.events;
  assert.ok(changed?.type === 'benchmarkRunChanged');
  assert.deepEqual([changed.patch.metrics?.ms, changed.patch.metrics?.diff, changed.patch.unpriced, changed.patch.interventions], [599_000, { files: 2, insertions: 10, deletions: 1 }, ['mystery'], []]);
  assert.deepEqual(ended, { type: 'benchmarkRunEnded', id: 'exp-1', token: 'tok1', status: 'error', at: new Date(Date.parse(AT) + 600_000).toISOString(), reason: 'MON-1: its Build run ended without hive_done' });
  assert.deepEqual(c.rig.calls, ['stop tok1']);
  assert.ok(c.lines.includes('benchmark exp-1 tok1: no price for mystery'));
});

test('a run that failed to prepare or boot ends error with its reason and empty metrics, never measured or stopped (#472)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }));
  const { running: _running, client: _client, ...unbooted } = liveRun('tok1');
  await endRun(c.ctx, { ...unbooted, failed: 'the daemon exited with 1' }, { outcome: 'error', reason: 'the daemon exited with 1' });
  assert.deepEqual(c.events[0], { type: 'benchmarkRunChanged', id: 'exp-1', token: 'tok1', patch: { metrics: noMetrics(), heldBy: undefined } });
  assert.deepEqual([c.latest()?.rounds[0].runs[0].status, c.latest()?.rounds[0].runs[0].reason], ['error', 'the daemon exited with 1']);
  assert.deepEqual(c.rig.calls, []);
});

test('startRun: a prepare that throws still records a running run under a drawn token, failed with the first line; a boot that throws fails the prepared run (#472)', async () => {
  const exp = experiment();
  const c = context(exp);
  const failed = await startRun({ ...c.ctx, io: { ...c.rig.io, prepareRun: async () => { throw new Error('workspace hive is gone\nmore'); } } }, exp, exp.arms[0], 1);
  assert.match(failed.token, /^[a-z][a-z0-9]{7}$/);
  assert.deepEqual([failed.failed, failed.client], ['workspace hive is gone', undefined]);
  assert.deepEqual(c.events[0], { type: 'benchmarkRunStarted', id: 'exp-1', run: {
    token: failed.token, armId: 'a1', round: 1, status: 'running', home: `/hive/benchmark/exp-1/runs/${failed.token}`, branch: `work/${failed.token}`,
    sleptMs: 0, delivered: 0, total: 1, interventions: [], startedAt: AT,
  } });
  const unbooted = await startRun({ ...c.ctx, io: { ...c.rig.io, boot: async () => { throw new Error('the daemon exited with 1 (see daemon.out)'); } } }, exp, exp.arms[1], 1);
  assert.deepEqual([unbooted.token, unbooted.failed, unbooted.client], ['tok1', 'the daemon exited with 1 (see daemon.out)', undefined]);
  const booted = await startRun(c.ctx, exp, exp.arms[0], 2);
  assert.deepEqual([booted.token, booted.failed, booted.client !== undefined, c.ctx.handles.has('tok2')], ['tok2', undefined, true, true]);
});

test('startRun: a boot that resolves after the loop aborted stops that run, keeps it out of the live handles and records nothing more (#1122)', async () => {
  const c = context(experiment({ status: 'running' }));
  const exp = c.latest() ?? experiment();
  const loop = new AbortController();
  const booting: RunContext = {
    ...c.ctx, signal: loop.signal,
    io: { ...c.rig.io, boot: async (home) => { loop.abort(); return { home, address: { port: 1, secret: 's' }, child: fakeChild().child }; } },
  };
  const handle = await startRun(booting, exp, exp.arms[0], 1);
  assert.deepEqual([handle.failed, handle.running, handle.client], ['aborted', undefined, undefined]);
  assert.deepEqual(c.rig.calls.filter((call) => call.startsWith('stop')), ['stop tok1']);
  assert.equal(booting.handles.size, 0);
  assert.deepEqual(c.events.map((e) => e.type), ['benchmarkRunStarted']);
});

test("watchOne watches the arm's tasks with the pace's timeout and the slept time so far, the open sleep included, and keeps the watch state (#472)", async () => {
  const exp = experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1', { sleptMs: 5_000 })] }] });
  const c = context(exp);
  const watching = watchOne(c.ctx, liveRun('tok1'));
  await until(() => c.rig.watchDeps.has('tok1'));
  const deps = c.rig.watchDeps.get('tok1');
  assert.ok(deps);
  assert.deepEqual([deps.timeoutMs, deps.sleptMs?.()], [exp.pace.runTimeoutMs, 5_000]);
  assert.deepEqual(c.rig.tasksOf.get('tok1'), [{ itemId: 'local:1', key: 'T1', title: 'One', blockedBy: [] }]);
  await c.ctx.dispatch({ type: 'benchmarkSlept', id: 'exp-1', sleep: { round: 1, at: AT, reason: 'night' } });
  c.advance(30_000);
  assert.equal(deps.sleptMs?.(), 35_000);
  c.rig.watching.get('tok1')?.({ outcome: 'timeout' });
  assert.deepEqual(await watching, { outcome: 'timeout' });
  assert.ok(c.ctx.watched.has('tok1'));
});

test('progress becomes delivered, total and running or waiting; the tokens are read at most once a minute; nothing while the experiment sleeps (#472)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }), { stageUsage: [{ taskId: 'local:1', stage: 'Build', byModel: { sonnet: { input: 4, output: 3, cache_write: 2, cache_read: 1 } } }] });
  void watchOne(c.ctx, liveRun('tok1'));
  await until(() => c.rig.watchDeps.has('tok1'));
  const deps = c.rig.watchDeps.get('tok1');
  assert.ok(deps?.onProgress);
  deps.onProgress({ delivered: 1, total: 2, waiting: true, tasks: [] });
  await until(() => c.events.length === 2);
  assert.deepEqual(c.events[0], { type: 'benchmarkRunChanged', id: 'exp-1', token: 'tok1', patch: { delivered: 1, total: 2, status: 'waiting', progress: [] } });
  assert.equal(c.latest()?.rounds[0].runs[0].metrics?.tokens, 10);
  deps.onProgress({ delivered: 2, total: 2, waiting: false, tasks: [] });
  await until(() => c.events.length === 3);
  await tick();
  assert.equal(c.events.length, 3, 'no second token read within the minute');
  c.advance(TOKENS_EVERY_MS);
  deps.onProgress({ delivered: 2, total: 2, waiting: true, tasks: [] });
  await until(() => c.events.length === 5);
  await c.ctx.dispatch({ type: 'benchmarkSlept', id: 'exp-1', sleep: { round: 1, at: AT, reason: 'night' } });
  const seen = c.events.length;
  deps.onProgress({ delivered: 0, total: 2, waiting: false, tasks: [] });
  await tick();
  assert.equal(c.events.length, seen);
});

test('the watch\'s live interventions become a benchmarkRunChanged with the list (#475)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }));
  void watchOne(c.ctx, liveRun('tok1'));
  await until(() => c.rig.watchDeps.has('tok1'));
  const deps = c.rig.watchDeps.get('tok1');
  assert.ok(deps?.onInterventions);
  const list = [{ at: AT, action: 'POST /signal', detail: '/signal', by: 'user' as const }];
  deps.onInterventions(list);
  await until(() => c.events.length === 1);
  assert.deepEqual(c.events[0], { type: 'benchmarkRunChanged', id: 'exp-1', token: 'tok1', patch: { interventions: list } });
  assert.deepEqual(c.latest()?.rounds[0].runs[0].interventions, list);
});

test('a metrics read that throws still ends the run with empty metrics and stops its daemon (#472)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }), { failReads: true });
  await endRun(c.ctx, liveRun('tok1'), { outcome: 'done' });
  assert.deepEqual([c.latest()?.rounds[0].runs[0].status, c.latest()?.rounds[0].runs[0].metrics], ['done', noMetrics()]);
  assert.deepEqual(c.rig.calls, ['stop tok1']);
  assert.ok(c.lines.includes('benchmark exp-1 tok1: metrics unread, counted as none'));
});

test('endRun stops the daemon even when a dispatch throws (#472)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }));
  const ctx = { ...c.ctx, dispatch: async () => { throw new Error('reducer'); } };
  await assert.rejects(endRun(ctx, liveRun('tok1'), { outcome: 'done' }));
  assert.deepEqual(c.rig.calls, ['stop tok1']);
});

test('a progress dispatch still in flight when the run ends lands before the end, and a late one is dropped (#472)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }));
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const inner = c.ctx.dispatch;
  const ctx: RunContext = { ...c.ctx, dispatch: async (event) => { if (event.type === 'benchmarkRunChanged' && event.patch.status === 'waiting') await held; await inner(event); } };
  void watchOne(ctx, liveRun('tok1'));
  await until(() => c.rig.watchDeps.has('tok1'));
  const deps = c.rig.watchDeps.get('tok1');
  deps?.onProgress?.({ delivered: 1, total: 2, waiting: true, tasks: [] });
  const ending = endRun(ctx, liveRun('tok1'), { outcome: 'done' });
  await tick();
  release();
  await ending;
  assert.equal(c.latest()?.rounds[0].runs[0].status, 'done');
  deps?.onProgress?.({ delivered: 0, total: 2, waiting: false, tasks: [] });
  await tick();
  assert.deepEqual([c.latest()?.rounds[0].runs[0].status, c.latest()?.rounds[0].runs[0].delivered], ['done', 1]);
});

test('a progress report after the run was interrupted does not set it back to running (#472)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1', { status: 'interrupted' })] }] }));
  void watchOne(c.ctx, liveRun('tok1'));
  await until(() => c.rig.watchDeps.has('tok1'));
  c.rig.watchDeps.get('tok1')?.onProgress?.({ delivered: 1, total: 2, waiting: false, tasks: [] });
  await tick();
  assert.deepEqual([c.events, c.latest()?.rounds[0].runs[0].status], [[], 'interrupted']);
});

test('endRun on a run interrupted meanwhile dispatches no end, yet stops its daemon (#472)', async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1', { status: 'interrupted' })] }] }));
  await endRun(c.ctx, liveRun('tok1'), { outcome: 'error', reason: 'the daemon is gone' });
  assert.deepEqual([c.events, c.latest()?.rounds[0].runs[0].status, c.rig.calls], [[], 'interrupted', ['stop tok1']]);
});

test("a progress step carries each task's state in seed order, kept on the run for the execution tab's bar (#465)", async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }));
  void watchOne(c.ctx, liveRun('tok1'));
  await until(() => c.rig.watchDeps.has('tok1'));
  c.rig.watchDeps.get('tok1')?.onProgress?.({
    delivered: 1, total: 3, waiting: true, tasks: [{ key: 'T1', state: 'done' }, { key: 'T2', state: 'waiting' }, { key: 'T3', state: 'open' }],
  });
  await until(() => c.events.length >= 1);
  assert.deepEqual(c.events[0], { type: 'benchmarkRunChanged', id: 'exp-1', token: 'tok1', patch: { delivered: 1, total: 3, status: 'waiting', progress: ['done', 'waiting', 'open'] } });
  assert.deepEqual(c.latest()?.rounds[0].runs[0].progress, ['done', 'waiting', 'open']);
});

test("endRun stops the run with the context's nested paths (#1087)", async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }));
  await endRun({ ...c.ctx, nested: ['docs'] }, liveRun('tok1'), { outcome: 'done' });
  assert.deepEqual(c.rig.calls, ['stop tok1 docs']);
});

test("watchOne hands the watch the base's manual gates and the run's entry stage (#1090)", async () => {
  const flow = { ...SETUP_FLOW, entry: 'Plan', stages: SETUP_FLOW.stages.map((s) => (s.name === 'Build' ? { ...s, approval: true as const, manualApproval: true as const } : s)) };
  const c = context(experiment({ status: 'running', base: { ...SETUP, flow }, rounds: [{ n: 1, runs: [run('tok1')] }] }));
  void watchOne(c.ctx, liveRun('tok1'));
  await until(() => c.rig.watchDeps.has('tok1'));
  const deps = c.rig.watchDeps.get('tok1');
  assert.deepEqual([deps?.manualStages, deps?.entryStage], [['Build'], 'Plan']);
});

test("endRun keeps the run's own approvals next to the daemon's interventions, in time order (#1090)", async () => {
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }));
  const pressed: Intervention = { at: AT, action: 'approve', detail: 'T1 · Build', by: 'run' };
  c.ctx.watched.set('tok1', { ...startWatch([]), pressed: [pressed] });
  await endRun(c.ctx, liveRun('tok1'), { outcome: 'done' });
  const changed = c.events[0];
  assert.ok(changed?.type === 'benchmarkRunChanged');
  assert.deepEqual(changed.patch.interventions, [pressed]);
});

test("a hold's start and end each dispatch one benchmarkRunChanged; the end patch carries the watch's final heldMs and no heldBy (#1151)", async () => {
  const rule: UsageRule = { source: 'week', percent: 90, maxWorkers: 0 };
  const c = context(experiment({ status: 'running', rounds: [{ n: 1, runs: [run('tok1')] }] }));
  const live = liveRun('tok1');
  const watching = watchOne(c.ctx, live);
  await until(() => c.rig.watchDeps.has('tok1'));
  const deps = c.rig.watchDeps.get('tok1');
  assert.ok(deps?.onHeld);
  deps.onHeld({ heldBy: rule, heldMs: 0 });
  deps.onHeld({ heldMs: 90_000 });
  await until(() => c.events.length === 2);
  assert.deepEqual(c.events.map((e) => (e.type === 'benchmarkRunChanged' ? e.patch : undefined)), [{ heldMs: 0, heldBy: rule }, { heldMs: 90_000, heldBy: undefined }]);
  assert.equal('heldBy' in (c.latest()?.rounds[0].runs[0] ?? {}), false);
  c.rig.watching.get('tok1')?.({ outcome: 'done' }, 120_000);
  assert.deepEqual(await watching, { outcome: 'done' });
  c.advance(600_000);
  await endRun(c.ctx, live, { outcome: 'done' });
  const patch = c.events.find((e, i) => i >= 2 && e.type === 'benchmarkRunChanged');
  assert.ok(patch?.type === 'benchmarkRunChanged');
  assert.deepEqual([patch.patch.heldMs, 'heldBy' in patch.patch, patch.patch.heldBy, patch.patch.metrics?.ms], [120_000, true, undefined, 480_000]);
  assert.equal(c.latest()?.rounds[0].runs[0].heldMs, 120_000);
});
