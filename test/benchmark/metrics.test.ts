import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { interventionsOf, noMetrics, parseShortstat, readInterventions, runMetrics, stageSpans } from '../../src/benchmark/metrics.js';
import { costOf, readStageUsage, type StageUsage } from '../../src/benchmark/prices.js';
import { type FactRecord, SCHEMA_VERSION, type Tokens, ZERO_TOKENS } from '../../src/facts.js';
import { openUsageStore } from '../../src/usage-store.js';
import { fakeLog } from '../fakes.js';
import { DONE_STAGE, observe, startWatch, type WatchState, type WatchTask } from '../../src/benchmark/watcher.js';
import type { ActivityRecord, Intervention, TaskUsage } from '../../src/types.js';
import { tempDir } from '../temp-dir.js';
import { snap, task, watchTask } from './fixtures.js';

const T0 = '2026-10-21T22:00:00.000Z';
// #629: usage and the reported result live on the task's activity record, not on the task
const withRecord = (state: ReturnType<typeof snap>, n: number, extra: Partial<ActivityRecord>): ReturnType<typeof snap> => ({
  ...state, activityRecords: state.activityRecords.map((r) => (r.taskIds[0] === `local:${n}` ? { ...r, ...extra } : r)),
});
const plus = (min: number): string => new Date(Date.parse(T0) + min * 60_000).toISOString();
const usage = (tokens: number, minutes: number, waitingMinutes = 0): TaskUsage => ({ tokens, ms: minutes * 60_000, waitingMs: waitingMinutes * 60_000, parts: [] });
const watchOf = (tasks: WatchTask[], stageRuns: WatchState['stageRuns']): WatchState => ({ tasks, released: [], entries: {}, stageRuns, sleptRuns: [], pressed: [] });
const FACTS = { startedAt: T0, endedAt: plus(60), sleptMs: 0, heldMs: 0, diff: { files: 0, insertions: 0, deletions: 0 }, usage: [] };
// Run B · par 1 of benchmark.hv.html's result screen: three of its tasks, HIV-415 restarted in Build, 30 minutes asleep, two models
const SCREEN_TASKS = [watchTask(1, [], 'HIV-413', 'cor do workspace no card'), watchTask(2, [], 'HIV-414', 'menu da source'), watchTask(3, [], 'HIV-415', 'paginação na coluna de concluídas')];
const MODEL_TOKENS = {
  'claude-opus-5-5': { input: 40_000, output: 300_000, cache_write: 200_000, cache_read: 1_500_000 },
  'claude-sonnet-5-5': { input: 10_000, output: 50_000, cache_write: 100_000, cache_read: 400_000 },
};
const read = (n: number): Tokens => ({ ...ZERO_TOKENS, cache_read: n });
const row = (n: number, stage: string, tokens: number, model = 'model-a'): StageUsage => ({ taskId: n === 0 ? '' : `local:${n}`, stage, byModel: { [model]: read(tokens) } });
// #1102: the stage.ended rows behind MODEL_TOKENS, 800K, 700K and 1.1M per task
const SCREEN_USAGE: StageUsage[] = [
  { taskId: 'local:1', stage: 'Build', byModel: { 'claude-opus-5-5': { input: 40_000, output: 300_000, cache_write: 200_000, cache_read: 260_000 } } },
  { taskId: 'local:2', stage: 'Build', byModel: { 'claude-opus-5-5': read(700_000) } },
  { taskId: 'local:3', stage: 'Build', byModel: { 'claude-opus-5-5': read(540_000), 'claude-sonnet-5-5': MODEL_TOKENS['claude-sonnet-5-5'] } },
];

test('stageSpans measures each stage up to the next entry, stops at Done, and runs an unfinished stage to the end (#105)', () => {
  const entries = [{ stage: 'Spec', at: T0 }, { stage: 'Plan', at: plus(10) }, { stage: 'Build', at: plus(40) }, { stage: 'Merge', at: plus(120) }, { stage: DONE_STAGE, at: plus(130) }];
  assert.deepEqual(stageSpans(entries, plus(500)), [{ stage: 'Spec', ms: 600_000 }, { stage: 'Plan', ms: 1_800_000 }, { stage: 'Build', ms: 4_800_000 }, { stage: 'Merge', ms: 600_000 }]);
  assert.deepEqual(stageSpans(entries.slice(0, 3), plus(100)), [{ stage: 'Spec', ms: 600_000 }, { stage: 'Plan', ms: 1_800_000 }, { stage: 'Build', ms: 3_600_000 }]);
  assert.deepEqual(stageSpans([], plus(1)), []);
});

test('parseShortstat reads git diff --shortstat, with either count missing and with no change (#105)', () => {
  assert.deepEqual(parseShortstat(' 12 files changed, 340 insertions(+), 25 deletions(-)\n'), { files: 12, insertions: 340, deletions: 25 });
  assert.deepEqual(parseShortstat(' 1 file changed, 1 insertion(+)\n'), { files: 1, insertions: 1, deletions: 0 });
  assert.deepEqual(parseShortstat(' 2 files changed, 3 deletions(-)\n'), { files: 2, insertions: 0, deletions: 3 });
  assert.deepEqual(parseShortstat(''), { files: 0, insertions: 0, deletions: 0 });
});

test("runMetrics gives the result screen's run B · par 1: tokens, time without sleep, waiting, restarts with where, diff and cost (#473)", () => {
  // the activity records' tokens are the main transcript's only: the run's come from usage.sqlite (#1102)
  const usages = [usage(1, 22), usage(1, 38), usage(1, 72, 18)];
  const state = usages.reduce((s, u, i) => withRecord(s, i + 1, { usage: u, result: { merged: true, testsGreen: true } }), snap([task(1, DONE_STAGE), task(2, DONE_STAGE), task(3, DONE_STAGE)]));
  const watch = watchOf(SCREEN_TASKS, { 'local:1': { Build: ['r1'] }, 'local:2': { Build: ['r2'] }, 'local:3': { Spec: ['r3'], Build: ['r4', 'r5'] } });
  const diff = { files: 33, insertions: 3480, deletions: 540 };
  const { metrics, unpriced } = runMetrics({ startedAt: T0, endedAt: plus(325), sleptMs: 30 * 60_000, heldMs: 0, watch, state, diff, usage: SCREEN_USAGE });
  assert.deepEqual(
    [metrics.tokens, metrics.ms, metrics.waitingMs, metrics.restarts, metrics.diff],
    [2_600_000, 17_700_000, 1_080_000, { count: 1, where: ['build · HIV-415'] }, diff],
  );
  assert.deepEqual(metrics.tasks.map((t) => [t.key, t.title, t.tokens, t.ms, t.restarts]), [
    ['HIV-413', 'cor do workspace no card', 800_000, 1_320_000, 0], ['HIV-414', 'menu da source', 700_000, 2_280_000, 0],
    ['HIV-415', 'paginação na coluna de concluídas', 1_100_000, 4_320_000, 1],
  ]);
  // The cost is the table's: the screen's $31 is sample data
  assert.deepEqual([metrics.costUsd, unpriced], [costOf(MODEL_TOKENS).usd, []]);
  assert.ok(metrics.costUsd > 0);
});

test("runMetrics counts restarts in every stage, one where entry per stage and task in seed order; a task's testsGreen is no metric; sleep past the span is 0 ms (#473, #1100)", () => {
  const watch = watchOf([watchTask(1), watchTask(2)], { 'local:1': { Spec: ['r1', 'r2'], Build: ['r3', 'r4'] }, 'local:2': { Plan: ['r5'], Build: ['r6', 'r7', 'r8'] } });
  const state = withRecord(withRecord(snap([task(1, DONE_STAGE), task(2, DONE_STAGE)]), 1, { result: { testsGreen: false } }), 2, { result: { testsGreen: true } });
  const { metrics } = runMetrics({ ...FACTS, sleptMs: 2 * 3_600_000, watch, state });
  assert.deepEqual(metrics.restarts, { count: 4, where: ['spec · T1', 'build · T1', 'build · T2'] });
  assert.deepEqual(metrics.tasks.map((t) => t.restarts), [2, 2]);
  assert.deepEqual([metrics.ms, metrics.costUsd], [0, 0]);
  assert.equal('tests' in metrics, false);
  assert.equal('tests' in noMetrics(), false);
});

const DONE: Intervention = { at: '2026-10-21T00:42:00.000Z', action: 'approve', detail: 'git push --force · denied by the arm rule', by: 'user' };
const recorder = (): { log: (line: string) => void; lines: string[] } => {
  const lines: string[] = [];
  return { lines, log: (line) => { lines.push(line); } };
};

test('readInterventions reads interventions.json, a missing file as none, and a half-written one as none with one line naming the home (#473)', async (t) => {
  const home = await tempDir(t, 'bench-');
  const { log, lines } = recorder();
  assert.deepEqual(await readInterventions(home, log), []);
  assert.equal(lines.length, 0, 'a run without interventions logs nothing'); // not deepEqual: it would narrow lines to never
  await writeFile(join(home, 'interventions.json'), JSON.stringify([DONE]));
  assert.deepEqual(await readInterventions(home, log), [DONE]);
  await writeFile(join(home, 'interventions.json'), JSON.stringify([DONE]).slice(0, 30));
  assert.deepEqual(await readInterventions(home, log), []);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(home));
});

test("interventionsOf keeps a person's interventions and the run's own approvals, and drops any other author (#1090)", () => {
  const pressed: Intervention = { ...DONE, action: 'approve', detail: 'T1 · Build', by: 'run' };
  assert.deepEqual(interventionsOf([DONE, pressed, { ...DONE, by: 'bot' }]), [DONE, pressed]);
});

test('readInterventions drops what is not an intervention, with one line that never quotes it (#473)', async (t) => {
  const home = await tempDir(t, 'bench-');
  const { log, lines } = recorder();
  await writeFile(join(home, 'interventions.json'), JSON.stringify([DONE, { ...DONE, by: 'worker' }, { ...DONE, detail: 1 }, 'x', null]));
  assert.deepEqual(await readInterventions(home, log), [DONE]);
  await writeFile(join(home, 'interventions.json'), JSON.stringify({ at: DONE.at }));
  assert.deepEqual(await readInterventions(home, log), []);
  // A lone object is not the file's shape, even a valid intervention: it is dropped whole
  await writeFile(join(home, 'interventions.json'), JSON.stringify(DONE));
  assert.deepEqual(await readInterventions(home, log), []);
  assert.equal(lines.length, 3);
  for (const line of lines) assert.ok(line.includes(home) && !line.includes('denied') && !line.includes(DONE.at), line);
});

test('readInterventions keeps only the four fields of each intervention (#473)', async (t) => {
  const home = await tempDir(t, 'bench-');
  await writeFile(join(home, 'interventions.json'), JSON.stringify([{ ...DONE, extra: 'x' }]));
  assert.deepEqual(await readInterventions(home, () => undefined), [DONE]);
});

test("a child the watcher adopted counts in the run: its row under <seed key>.<n> and its tokens in the total (#672)", () => {
  const seed = task(1, DONE_STAGE);
  const child = { ...task(2, DONE_STAGE), item: { ...task(2, DONE_STAGE).item, parent: 'local:1' } };
  const state = withRecord(withRecord(snap([seed, child]), 1, { usage: usage(1, 1) }), 2, { usage: usage(1, 2) });
  const { watch } = observe(startWatch([watchTask(1)]), state, new Date(T0));
  const { metrics } = runMetrics({ ...FACTS, watch, state, usage: [row(1, 'Build', 100), row(2, 'Build', 400)] });
  assert.deepEqual([metrics.tokens, metrics.tasks.map((t) => t.key)], [500, ['T1', 'T1.1']]);
});

test("stageTokens merges one stage's rows in first-appearance order and keeps a row with no stage under ''; a row of a task outside the watch counts only in the run's total (#672, #1102)", () => {
  const usage = [row(1, 'Spec', 100), row(1, 'Build', 300), row(1, 'Spec', 50, 'model-b'), row(1, '', 25), row(9, 'Build', 1_000), row(0, '', 7)];
  const { metrics } = runMetrics({ ...FACTS, watch: watchOf([watchTask(1)], {}), state: snap([task(1, DONE_STAGE)]), usage });
  const [only] = metrics.tasks;
  assert.deepEqual(only.stageTokens, [{ stage: 'Spec', tokens: 150 }, { stage: 'Build', tokens: 300 }, { stage: '', tokens: 25 }]);
  assert.deepEqual([only.tokens, metrics.tokens], [475, 1_482]);
  const [bare] = runMetrics({ ...FACTS, watch: watchOf([watchTask(1)], {}), state: snap([task(1, 'Spec')]) }).metrics.tasks;
  assert.deepEqual([bare.tokens, bare.stageTokens], [0, []], 'no row, no tokens and no stage');
});

const SUBAGENTS: Tokens = { input: 0, output: 40, cache_write: 0, cache_read: 960 };
const BUILD_TOKENS: Tokens = { input: 10, output: 90, cache_write: 0, cache_read: 1_900 }; // 2K, 1K of them the subagents'
// A Build whose run dispatched subagents: stage.ended's tokens and tokens_by_model hold them, the transcript's turn deltas do not
const buildEnded: FactRecord = {
  schema_version: SCHEMA_VERSION, ts: T0, event: 'stage.ended', level: 'info', task_id: 'local:1', task: '1', stage: 'Build', agent: 'claude', outcome: 'done',
  duration_ms: 60_000, waited_ms: 0, tokens: BUILD_TOKENS, subagent_tokens: SUBAGENTS, models: ['claude-sonnet-5-5'],
  tokens_by_model: { 'claude-sonnet-5-5': BUILD_TOKENS }, tool_counts: {},
};

test("a stage that ran a subagent counts its tokens in the run's total, the task's and the stage's row, and the cost is priced from the same rows (#1102)", async (t) => {
  const home = await tempDir(t, 'bench-');
  const store = await openUsageStore(home, fakeLog().log);
  store.write(buildEnded);
  store.close();
  const usage = await readStageUsage(home);
  const state = withRecord(snap([task(1, DONE_STAGE)]), 1, { usage: { tokens: 1_000, ms: 0, waitingMs: 0, parts: [{ stage: 'Build', agent: 'claude', tokens: 1_000, ms: 0, waitingMs: 0 }] } });
  const { metrics } = runMetrics({ ...FACTS, watch: watchOf([watchTask(1)], {}), state, usage });
  const [build] = metrics.tasks;
  assert.deepEqual([metrics.tokens, build.tokens, build.stageTokens], [2_000, 2_000, [{ stage: 'Build', tokens: 2_000 }]]);
  assert.equal(metrics.costUsd, costOf({ 'claude-sonnet-5-5': BUILD_TOKENS }).usd);
});

test('runMetrics leaves the slept and the held time out of ms together, floored at 0 (#1151)', () => {
  const facts = { ...FACTS, watch: watchOf([watchTask(1)], {}), state: snap([task(1, DONE_STAGE)]) };
  assert.equal(runMetrics({ ...facts, sleptMs: 10 * 60_000, heldMs: 20 * 60_000 }).metrics.ms, 30 * 60_000);
  assert.equal(runMetrics({ ...facts, sleptMs: 40 * 60_000, heldMs: 40 * 60_000 }).metrics.ms, 0);
});
