import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf } from '../src/activities.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { Activity, HiveEvent, Item, Stage, State, Task, Transition } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { activityIdOf, withWork } from './fixtures/work.js';

// A task taken back to a stage that creates tasks, its decomposition not written yet (#1240): it awaits approval there and no agent runs, with a
// free worker, a green signal and auto on.

const ID = 'board:item1';
const ITEM: Item = { itemId: ID, id: '1', title: 'Goal', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' };
const TASK: Task = { item: ITEM, stage: 'Build', boardColumn: 'Building', auto: true, workspace: 'hive', enteredAt: '2026-12-19T09:00:00.000Z' };
const SPLIT: Stage = { name: 'Split', from: { board: ['Splitting'] }, prompt: '/hive:decomposition {url}', approval: true, onApprove: ['createTasks'] };
const BUILD: Stage = { name: 'Build', from: { board: ['Building'] } };
const TRANSITIONS: Transition[] = [{ from: 'Split', to: 'Build', when: 'approved' }];
const PENDING = { decomposition: 'd.md' };

interface Setup { split?: Partial<Stage>; result?: Record<string, unknown>; work?: Partial<Activity>; transitions?: Transition[] }
const inBuild = ({ split = {}, result = PENDING, work = { worktree: '/w/1' }, transitions = TRANSITIONS }: Setup = {}): State =>
  withWork({ ...initialState(1), signal: 'green', workspaces: ['hive'], syncs: { board: {} }, ...flowed([{ ...SPLIT, ...split }, BUILD], transitions), tasks: [TASK] }, ID, work, { result });

const ENTRY = { item: ITEM, column: 'Splitting' };
const BACK: [string, HiveEvent][] = [
  ['a move by hand', { type: 'moveToStage', taskId: ID, stage: 'Split' }],
  ['a drag', { type: 'moveToStage', taskId: ID, stage: 'Split', drop: {} }],
  ['a poll', { type: 'poll', source: 'board', items: [ENTRY] }],
  ['an item re-read', { type: 'itemRead', source: 'board', itemId: ID, entry: ENTRY }],
];
const outcome = (state: State, event: HiveEvent): unknown[] => {
  const next = reduce(state, event);
  return [next.state.tasks[0]?.stage, activityOf(next.state, ID)?.approval !== undefined, next.effects.some((e) => e.type === 'spawn')];
};

test('a move by hand, a drag, a column change and an item re-read back into the stage leave the task awaiting, with no spawn (#1240)', () => {
  for (const [name, event] of BACK) assert.deepEqual(outcome(inBuild(), event), ['Split', true, false], name);
});

test('the stage runs its agent as before once the decomposition is written, with no worktree, with no createTasks or with nowhere to approve to (#1240)', () => {
  const cases: [string, Setup][] = [
    ['written', { result: { ...PENDING, decompositionIssues: { done: 3 } } }], ['none', { result: {} }], ['no worktree', { work: {} }], ['worktree gone', { work: { worktree: '/w/1', worktreeGone: true } }],
    ['no createTasks', { split: { onApprove: ['merge'] } }], ['no exit', { transitions: [] }],
  ];
  for (const [name, setup] of cases) assert.deepEqual(outcome(inBuild(setup), BACK[0][1]), ['Split', false, true], name);
});

test('a feedback transition into the stage still runs the agent, which reads the feedback (#1240)', () => {
  const REVIEW: Stage = { name: 'Review', from: {}, prompt: '/review', approval: true };
  const state = withWork(
    { ...initialState(1), signal: 'green', workspaces: ['hive'], syncs: { board: {} }, ...flowed([SPLIT, REVIEW], [...TRANSITIONS, { from: 'Review', to: 'Split', when: 'feedback' }]), tasks: [{ ...TASK, stage: 'Review' }] },
    ID, { worktree: '/w/1', approval: { since: '2026-12-19T10:00:00.000Z' } }, { result: PENDING },
  );
  assert.deepEqual(outcome(state, { type: 'feedback', activityId: activityIdOf(ID), text: 'split it again', start: true }), ['Split', false, true]);
});

test('approving a task taken back moves it on, as any awaited approval does (#1240)', () => {
  const back = reduce(inBuild(), BACK[0][1]).state;
  assert.equal(reduce(back, { type: 'approve', activityId: activityIdOf(ID) }).state.tasks[0]?.stage, 'Build');
});
