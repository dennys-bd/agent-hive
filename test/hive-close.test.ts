import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce } from '../src/orchestrator.js';
import { runStages } from '../src/benchmark/arm-config.js';
import { DONE_STAGE } from '../src/benchmark/watcher.js';
import { type BenchFlow, END, type Effect, type SourceAction, type Stage, type State, type Task, type Transition } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';

// #1086: a hive close closes a task created in the Hive and leaves it where its transition put it; every ref to it reads closed in the same
// reduction, so a task it alone blocked is free to start. Every state goes through reduce, as the Hive runs it.

const CLOSE: Record<string, SourceAction[]> = { hive: [{ type: 'close' }] };
const BUILD: Stage = { name: 'Build', from: {}, prompt: '/build {title}' };
const REVIEW: Stage = { name: 'Review', from: {}, prompt: '/review {title}' };
const HOLD: Stage = { name: 'Hold', from: {} }; // no prompt: a task waits there

const hive = (n: number): Task => ({ item: { itemId: `local:${n}`, id: `HIVE-${n}`, title: `T${n}`, body: '', url: '' }, stage: 'Build', boardColumn: '', created: true, auto: true, workspace: 'hive' });
const stateOf = (stages: Stage[], transitions: Transition[], tasks: Task[]): State =>
  ({ ...initialState(1), workspaces: ['hive'], ...flowed(stages, transitions), tasks, localCount: tasks.length });
const taskOf = (state: State, itemId: string): Task | undefined => state.tasks.find((t) => t.item.itemId === itemId);
const spawned = (effects: Effect[]): string[] => effects.flatMap((e) => (e.type === 'spawn' ? [e.task.item.itemId] : []));
const started = (state: State): State => reduce(state, { type: 'start', itemId: 'local:1' }).state;
// itemId blocked by ref; the fill that follows starts the first free task in the one worker
const blocked = (state: State, itemId: string, ref: string): State =>
  reduce(state, { type: 'blockerSet', itemId, change: { action: 'add', kind: 'blockedBy', ref } }).state;

// The worker's hive_done then its Stop: what ends a stage (#134); the effects of both reductions
function stageEnd(state: State): { state: State; effects: Effect[] } {
  const ptyId = state.workers[0].runId!;
  const done = reduce(state, { type: 'done', ptyId });
  const stop = reduce(done.state, { type: 'hook', ptyId, gitlabHosts: [], payload: { hook_event_name: 'Stop' } });
  return { state: stop.state, effects: [...done.effects, ...stop.effects] };
}

test('a transition whose sources close the hive task closes it and moves it on: the prompt stage it enters still runs it (#1086)', () => {
  const { state, effects } = stageEnd(started(stateOf([BUILD, REVIEW], [{ from: 'Build', to: 'Review', when: 'done', sources: CLOSE }], [hive(1)])));
  assert.deepEqual([taskOf(state, 'local:1')?.stage, taskOf(state, 'local:1')?.item.closed], ['Review', true]);
  assert.deepEqual(spawned(effects), ['local:1'], 'closed or not, Review runs it');
  assert.equal(effects.some((e) => e.type === 'sourceAction'), false, 'no source write: the Hive is the hive source\'s store');
});

test('closed into a stage that runs nothing, the hive task waits there, closed (#1086)', () => {
  const { state, effects } = stageEnd(started(stateOf([BUILD, HOLD], [{ from: 'Build', to: 'Hold', when: 'done', sources: CLOSE }], [hive(1)])));
  assert.deepEqual([taskOf(state, 'local:1')?.stage, taskOf(state, 'local:1')?.item.closed], ['Hold', true]);
  assert.deepEqual(spawned(effects), []);
});

test('a hive task through end leaves the state, closed by a hive close or not, and the task it blocked is free and starts (#56, #1086)', () => {
  for (const sources of [undefined, CLOSE]) {
    const out: Transition = { from: 'Build', to: END, when: 'done', ...(sources === undefined ? {} : { sources }) };
    const run = blocked(stateOf([BUILD], [out], [hive(1), hive(2)]), 'local:2', 'HIVE-1');
    assert.deepEqual(taskOf(run, 'local:2')?.item.blockedBy, ['HIVE-1'], 'blocked before the end');
    const { state, effects } = stageEnd(run);
    const second = taskOf(state, 'local:2');
    assert.equal(taskOf(state, 'local:1'), undefined);
    assert.deepEqual([second?.item.blockers?.blockedBy, second?.item.blockedBy], [[{ id: 'HIVE-1', title: 'T1', state: 'closed' }], undefined]);
    assert.deepEqual(spawned(effects), ['local:2'], 'the freed worker takes it in the same reduction');
  }
});

test('the issue\'s Done: a run\'s child reaching Delivered is closed there, and the child it blocked is free and starts in the same reduction (#1086)', () => {
  const flow: BenchFlow = { copiedAt: '2026-12-01T09:00:00.000Z', commands: [], dropped: [], stages: [{ name: 'Build', prompt: '/build {title}' }], transitions: [{ from: 'Build', to: END, when: 'done' }] };
  const { stages, transitions } = runStages(flow, 'claude');
  const run = blocked(stateOf(stages, transitions, [hive(1), hive(2)]), 'local:2', 'HIVE-1'); // two adopted children, the second blocked by the first
  assert.deepEqual([taskOf(run, 'local:1')?.stage, taskOf(run, 'local:2')?.item.blockedBy], ['Build', ['HIVE-1']], 'the first runs, the second waits behind it');
  const { state, effects } = stageEnd(run);
  const [first, second] = [taskOf(state, 'local:1'), taskOf(state, 'local:2')];
  assert.deepEqual([first?.stage, first?.item.closed], [DONE_STAGE, true], 'kept in Delivered, where the watcher counts it');
  assert.equal(second?.item.blockedBy, undefined, 'no blockedBy gate');
  assert.deepEqual(spawned(effects), ['local:2']);
});
