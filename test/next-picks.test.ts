import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskOfWorker } from '../src/activities.js';
import type { LegacyStage } from '../src/config-migrate.js';
import { gateOf, startable } from '../src/fill.js';
import { nextPicks } from '../src/next-picks.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { Activity, Item, Signal, StartHold, State, Task } from '../src/types.js';
import { chained } from './fakes.js';
import { withWork } from './fixtures/work.js';

// The automation's next picks (#1394): the places while no worker is free, and why each other task waits. ops is the last stage and has no
// limit: the runners that fill the workers sit there.
const STAGES: LegacyStage[] = [
  { name: 'spec', from: {}, prompt: '/spec' }, { name: 'build', from: {}, prompt: '/build' }, { name: 'ops', from: {}, prompt: '/ops' }, { name: 'review', from: {} },
];
const NOW = Date.now();
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const iso = (ms: number): string => new Date(ms).toISOString();
const idOf = (n: number): string => `board:item${n}`;
const item = (n: number): Item => ({ itemId: idOf(n), id: String(n), title: `Task ${n}`, body: '', url: '', source: 'board' });
const waiting = (n: number, stage: string, extra: Partial<Task> = {}): Task => ({ item: item(n), stage, boardColumn: stage, auto: true, ...extra });
const patched = (name: string, patch: Partial<LegacyStage>): LegacyStage[] => STAGES.map((s) => (s.name === name ? { ...s, ...patch } : s));
const hive = (tasks: Task[], stages: LegacyStage[] = STAGES, max = 1): State =>
  ({ ...initialState(max), signal: 'green', workspaces: ['hive'], syncs: { board: {} }, ...chained(stages), tasks });
const runners = (count: number): number[] => Array.from({ length: count }, (_, i) => 101 + i);
/** Every one of `max` workers busy: `inBuild` of them in build, the rest in ops; then `tasks` arrive. */
function full(tasks: Task[], { stages = STAGES, max = 1, inBuild = 0 }: { stages?: LegacyStage[]; max?: number; inBuild?: number } = {}): State {
  const busy = runners(max).map((n, i) => waiting(n, i < inBuild ? 'build' : 'ops'));
  const running = reduce(hive(busy, stages, max), { type: 'setBudget', budget: {} }).state;
  return { ...running, tasks: [...running.tasks, ...tasks] };
}
const spent = (state: State, budget: State['budget'], ageMs = MINUTE_MS): State => ({ ...state, budget, usage: [{ at: iso(NOW - ageMs), tokens: 100 }] });
const under = (state: State, signal: Signal): State => ({ ...state, signal });
const ids = (places: Record<string, number>): string[] => Object.entries(places).sort(([, a], [, b]) => a - b).map(([id]) => id.replace('board:item', ''));
const holdsOf = (state: State, n = 1): StartHold[] | undefined => nextPicks(state, NOW).holds[idOf(n)];

test('with every worker busy, freeing one at a time starts the tasks in the order of their places, priorities and a capped stage included (#1394)', () => {
  const tasks = [waiting(1, 'build'), waiting(2, 'build'), waiting(3, 'build'), waiting(4, 'spec', { priority: -1 }), waiting(5, 'spec'), waiting(6, 'spec', { priority: 1 })];
  let state = full(tasks, { stages: patched('build', { maxWorkers: 2 }), max: 5 });
  const { places } = nextPicks(state, NOW);
  assert.deepEqual(ids(places), ['6', '1', '2', '5', '4'], 'build is full once 1 and 2 are in it, so 3 has no place');
  const started: string[] = [];
  for (const n of runners(5)) {
    const ptyId = state.workers.find((w) => taskOfWorker(state, w)?.item.itemId === idOf(n))!.runId!;
    const next = reduce(state, { type: 'exit', ptyId });
    started.push(...next.effects.flatMap((e) => (e.type === 'spawn' ? [e.task.item.id] : [])));
    state = next.state;
  }
  assert.deepEqual(started, ids(places));
});

test('no place with room for a worker, with the budget spent, with a limit of 0 or under a row that starts and resumes nothing (#1394)', () => {
  const task = waiting(1, 'build');
  assert.deepEqual(nextPicks(hive([task]), NOW), { places: {}, holds: {} }, 'with room the task is about to start: neither a place nor a reason');
  assert.deepEqual(nextPicks(full([task]), NOW).places, { [idOf(1)]: 1 });
  const none: [string, State][] = [
    ['budget', spent(full([task]), { maxTokensPerHour: 100 })],
    ['limit 0', hive([task], STAGES, 0)],
    ['a rule at 0', { ...full([task]), usageRules: [{ source: 'week', percent: 0, maxWorkers: 0 }] }],
    ['red', under(full([task]), 'red')],
  ];
  for (const [why, state] of none) assert.deepEqual(nextPicks(state, NOW).places, {}, why);
});

test('a worker limit a rule lowered counts as every worker busy: the places show (#1394)', () => {
  const state: State = { ...hive([waiting(1, 'build')], STAGES, 3), usageRules: [{ source: 'week', percent: 0, maxWorkers: 1 }] };
  assert.deepEqual(nextPicks(state, NOW).places, {}, 'one worker is still allowed');
  const busy: State = { ...full([waiting(1, 'build')]), maxConcurrent: 3, usageRules: state.usageRules };
  assert.deepEqual(nextPicks({ ...busy, workers: [...busy.workers, { id: 'free', status: 'empty' }] }, NOW).places, { [idOf(1)]: 1 });
});

test('under tree a new task of no started tree has no place, and a started one has (#1394)', () => {
  const state = under(withWork(full([waiting(1, 'build'), waiting(2, 'build')]), idOf(2), { worktree: '/w/2' }), 'yellow');
  assert.deepEqual(nextPicks(state, NOW).places, { [idOf(2)]: 1 });
  assert.deepEqual(holdsOf(state), [{ kind: 'signal', effect: 'newTasksFromTree' }]);
});

test('a stage the picks ahead will fill: limit 2, one in use, three ready; the first has a place and the others say one is ahead (#1394)', () => {
  const state = full([1, 2, 3].map((n) => waiting(n, 'build')), { stages: patched('build', { maxWorkers: 2 }), max: 2, inBuild: 1 });
  const past: StartHold[] = [{ kind: 'stageLimit', used: 1, ahead: 1, limit: 2 }];
  assert.deepEqual(nextPicks(state, NOW), { places: { [idOf(1)]: 1 }, holds: { [idOf(2)]: past, [idOf(3)]: past } });
});

// Two workers busy, one of them in the workspace hive (in build when `inBuild`), the other in site; then `tasks` arrive (#1401)
function halfInHive(tasks: Task[], workspaceCaps: Record<string, number>, stages: LegacyStage[] = STAGES, inBuild = 0): State {
  const state = full(tasks, { stages, max: 2, inBuild });
  return { ...state, workspaces: ['hive', 'site'], workspaceCaps, tasks: state.tasks.map((c) => (c.item.itemId === idOf(102) ? { ...c, workspace: 'site' } : c)) };
}
const inHive = (n: number, stage: string): Task => waiting(n, stage, { workspace: 'hive' });

test('a workspace the picks ahead will fill: limit 2, one in use, three ready; the first has a place and the others say one is ahead (#1401)', () => {
  const state = halfInHive([1, 2, 3].map((n) => inHive(n, 'build')), { hive: 2 });
  const past: StartHold[] = [{ kind: 'workspaceLimit', workspace: 'hive', used: 1, ahead: 1, limit: 2 }];
  assert.deepEqual(nextPicks(state, NOW), { places: { [idOf(1)]: 1 }, holds: { [idOf(2)]: past, [idOf(3)]: past } });
});

test('a task behind both caps has both holds, the stage\'s first, full now or filled by the picks ahead; one full now shows alone (#1401)', () => {
  const now = { ...hive([inHive(1, 'build')], patched('build', { maxWorkers: 0 })), workspaceCaps: { hive: 0 } };
  assert.deepEqual(holdsOf(now), [{ kind: 'stageLimit', used: 0, ahead: 0, limit: 0 }, { kind: 'workspaceLimit', workspace: 'hive', used: 0, ahead: 0, limit: 0 }]);
  const ahead = halfInHive([inHive(1, 'build'), inHive(2, 'build')], { hive: 2 }, patched('build', { maxWorkers: 2 }), 1);
  assert.deepEqual(holdsOf(ahead, 2), [{ kind: 'stageLimit', used: 1, ahead: 1, limit: 2 }, { kind: 'workspaceLimit', workspace: 'hive', used: 1, ahead: 1, limit: 2 }]);
  const mixed = halfInHive([inHive(1, 'spec'), inHive(2, 'build')], { hive: 2 }, patched('build', { maxWorkers: 1 }), 1);
  assert.deepEqual(nextPicks(mixed, NOW), { places: { [idOf(1)]: 1 }, holds: { [idOf(2)]: [{ kind: 'stageLimit', used: 1, ahead: 0, limit: 1 }] } });
});

test('only a given place takes room: a task its stage holds leaves the workspace\'s to the next one (#1401)', () => {
  const state = halfInHive([inHive(1, 'build'), inHive(2, 'build'), inHive(3, 'spec')], { hive: 3 }, patched('build', { maxWorkers: 2 }), 1);
  assert.deepEqual(nextPicks(state, NOW), {
    places: { [idOf(1)]: 1, [idOf(3)]: 2 }, holds: { [idOf(2)]: [{ kind: 'stageLimit', used: 1, ahead: 1, limit: 2 }] },
  });
});

test('each hold appears alone for a task only it holds (#1394)', () => {
  const task = waiting(1, 'build');
  const entered = iso(NOW - 18 * MINUTE_MS);
  const late = patched('build', { after: '30m' });
  const begun = (state: State): State => withWork(state, idOf(1), { worktree: '/w/1' });
  const cases: [string, State, StartHold][] = [
    ['auto off', hive([{ ...task, auto: false }]), { kind: 'autoOff' }],
    ['no workspace', { ...hive([task]), workspaces: [] }, { kind: 'noWorkspace' }],
    ['blocked', hive([{ ...task, item: { ...task.item, blockedBy: ['9'] } }]), { kind: 'blocked' }],
    ['blocked by an ancestor\'s blocker', hive([{ ...task, item: { ...task.item, inheritedBlockedBy: [{ id: '9', via: '3' }] } }]), { kind: 'blocked' }],
    ['delay', hive([{ ...task, enteredAt: entered }], late), { kind: 'delay', dueAt: iso(NOW + 12 * MINUTE_MS) }],
    ['delay, past the last date there is', hive([{ ...task, enteredAt: entered }], patched('build', { after: '999999999d' })), { kind: 'delay' }],
    ['delay, no poll yet', hive([task], late), { kind: 'delay' }],
    ['stage limit', hive([task], patched('build', { maxWorkers: 0 })), { kind: 'stageLimit', used: 0, ahead: 0, limit: 0 }],
    ['workspace limit', { ...hive([task]), workspaceCaps: { hive: 0 } }, { kind: 'workspaceLimit', workspace: 'hive', used: 0, ahead: 0, limit: 0 }],
    ['signal, a new task under red', under(hive([task]), 'red'), { kind: 'signal', effect: 'noNewTasks' }],
    ['signal, a new task under yellow', under(hive([task]), 'yellow'), { kind: 'signal', effect: 'newTasksFromTree' }],
    ['signal, a started task under red', under(begun(hive([task])), 'red'), { kind: 'signal', effect: 'noResume' }],
    ['budget, the hour', spent(hive([task]), { maxTokensPerHour: 100 }), { kind: 'budget', window: 'hour', used: 100, limit: 100 }],
    ['budget, the day', spent(hive([task]), { maxTokensPerHour: 100, maxTokensPerDay: 50 }, 2 * HOUR_MS), { kind: 'budget', window: 'day', used: 100, limit: 50 }],
    ['budget, both: the hour', spent(hive([task]), { maxTokensPerHour: 100, maxTokensPerDay: 50 }), { kind: 'budget', window: 'hour', used: 100, limit: 100 }],
    ['worker limit', hive([task], STAGES, 0), { kind: 'workerLimit' }],
  ];
  for (const [why, state, hold] of cases) assert.deepEqual(holdsOf(state), [hold], why);
});

test('a task several gates hold gets all of them, what the user must do first (#1394)', () => {
  const task = waiting(1, 'build', { auto: false, enteredAt: iso(NOW), item: { ...item(1), blockedBy: ['9'] } });
  const state = under(spent({ ...hive([task], patched('build', { after: '30m', maxWorkers: 0 }), 0), workspaces: [] }, { maxTokensPerHour: 100 }), 'red');
  assert.deepEqual(holdsOf(state)?.map((h) => h.kind), ['autoOff', 'noWorkspace', 'blocked', 'delay', 'stageLimit', 'signal', 'budget', 'workerLimit']);
});

test('having no hold, or only one with tasks ahead, is the same as being startable (#1394)', () => {
  const flags = [false, true];
  const combos = flags.flatMap((auto) => flags.flatMap((blocked) => flags.flatMap((due) => flags.flatMap((begun) => flags.flatMap((placed) => ['spec', 'build'].map((stage) => ({ auto, blocked, due, begun, placed, stage })))))));
  const tasks = combos.map(({ auto, blocked, due, placed, stage }, i) => waiting(i + 1, stage, {
    auto, enteredAt: iso(due ? NOW - HOUR_MS : NOW), workspace: placed ? 'hive' : 'gone', item: { ...item(i + 1), ...(blocked ? { blockedBy: ['9'] } : {}) },
  }));
  const stages = [{ ...STAGES[0], after: '30m' }, { ...STAGES[1], after: '30m', maxWorkers: 3 }, STAGES[2], STAGES[3]];
  const begun = (state: State): State => combos.reduce((acc, c, i) => (c.begun ? withWork(acc, idOf(i + 1), { worktree: `/w/${i + 1}` }) : acc), state);
  const caps: (Record<string, number> | undefined)[] = [undefined, { hive: 3 }, { hive: 0 }]; // #1401
  const isAhead = (h: StartHold): boolean => (h.kind === 'stageLimit' || h.kind === 'workspaceLimit') && h.ahead > 0;
  for (const signal of ['green', 'yellow', 'red'] as const) {
    for (const workspaceCaps of caps) {
      for (const open of [begun(under(hive(tasks, stages), signal)), begun(under(full(tasks, { stages }), signal))]) {
        const state: State = { ...open, workspaceCaps };
        const { holds } = nextPicks(state, NOW);
        const free = tasks.map((c) => c.item.itemId).filter((id) => (holds[id] ?? []).every(isAhead));
        assert.deepEqual(free.sort(), startable(state, gateOf(state, NOW), NOW).map((c) => c.item.itemId).sort(), `${signal} ${JSON.stringify(workspaceCaps)}`);
      }
    }
  }
});

test('stopped, failed, running, in approval, leaving and epic tasks, and tasks a worker never runs, are in neither map (#1394)', () => {
  const work = (fields: Partial<Activity>): State => withWork(full([waiting(1, 'build', { auto: false })]), idOf(1), fields);
  const { stage: _stage, ...outside } = waiting(1, 'build');
  const cases: [string, State][] = [
    ['stopped', work({ stopped: true })], ['failed', work({ error: 'boom' })], ['running', work({ workerId: 'w9' })],
    ['in approval', work({ approval: { since: iso(NOW) } })], ['leaving', full([waiting(1, 'build', { leaving: true })])],
    ['epic', full([waiting(1, 'build', { item: { ...item(1), epic: { follows: 'behind', switchAt: 'build', deleteActivity: false } } })])],
    ['a stage with no prompt', full([waiting(1, 'review')])], ['outside the flow', full([outside])],
    ['a wait', full([waiting(1, 'review')], { stages: patched('review', { action: 'wait', conditions: ['merge'] }) })],
    ['a delete-activity stage', full([waiting(1, 'review')], { stages: patched('review', { action: 'deleteActivity' }) })],
  ];
  for (const [why, state] of cases) assert.deepEqual(nextPicks(state, NOW), { places: {}, holds: {} }, why);
});
