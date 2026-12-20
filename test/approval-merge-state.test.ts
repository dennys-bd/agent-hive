import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf, prsOf } from '../src/activities.js';
import { describeEvent } from '../src/log.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { ApprovalMerge, ApprovalMergePr, HiveEvent, Item, Stage, State, Task, Transition } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { activityIdOf, withWork } from './fixtures/work.js';

// Where an approval's merge is (#1240), in State: written on the approval that started it, and what it holds meanwhile.

const ID = 'board:item1';
const SINCE = '2026-12-19T10:00:00.000Z';
const URL = 'https://github.com/o/r/pull/7';
const ITEM: Item = { itemId: ID, id: '1', title: 'Goal', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' };
const TASK: Task = { item: ITEM, stage: 'Split', boardColumn: 'Splitting', auto: true, workspace: 'hive' };
const STAGES: Stage[] = [{ name: 'Split', from: { board: ['Splitting'] }, prompt: '/x', approval: true, onApprove: ['merge'] }, { name: 'Build', from: { board: ['Building'] } }];
const TRANSITIONS: Transition[] = [{ from: 'Split', to: 'Build', when: 'approved' }, { from: 'Split', to: 'Build', when: 'feedback' }];
const line = (state: ApprovalMergePr['state']): ApprovalMerge => ({ state: 'running', prs: [{ url: URL, method: 'squash', head: 'a'.repeat(40), state }] });
const stateOf = (merge?: ApprovalMerge, tasks: Task[] = [TASK]): State => withWork(
  { ...initialState(0), signal: 'red', workspaces: ['hive'], syncs: { board: {} }, ...flowed(STAGES, TRANSITIONS), tasks }, ID, { approval: { since: SINCE, ...(merge === undefined ? {} : { merge }) } },
);
const merging = (merge: ApprovalMerge, since = SINCE): HiveEvent => ({ type: 'approvalMerge', activityId: activityIdOf(ID), since, merge });

test('approvalMerge writes where the merge is on the approval that started it, and nothing on another one or on none (#1240)', () => {
  const state = stateOf();
  assert.deepEqual(activityOf(reduce(state, merging(line('queued'))).state, ID)?.approval, { since: SINCE, merge: line('queued') });
  assert.equal(activityOf(reduce(state, merging(line('queued'), '2026-12-19T11:00:00.000Z')).state, ID)?.approval?.merge, undefined);
  const { state: moved } = reduce(state, { type: 'moveToStage', taskId: ID, stage: 'Build' });
  assert.equal(activityOf(reduce(moved, merging(line('queued'))).state, ID)?.approval, undefined);
});

test('approvalMerge without a merge takes it off the approval, which awaits as before (#1240)', () => {
  const dropped: HiveEvent = { type: 'approvalMerge', activityId: activityIdOf(ID), since: SINCE };
  assert.deepEqual(activityOf(reduce(stateOf(line('checks')), dropped).state, ID)?.approval, { since: SINCE });
  assert.match(describeEvent(dropped), /^approvalMerge activity=\S+ dropped$/);
});

test('a feedback while the host takes a merge changes nothing; while the run waits for checks it answers, and the merge goes with the approval (#1240)', () => {
  const feedback: HiveEvent = { type: 'feedback', activityId: activityIdOf(ID), text: 'no', start: false };
  const held = stateOf(line('merging'));
  assert.equal(activityOf(reduce(held, feedback).state, ID)?.approval?.merge?.state, 'running');
  const waited = reduce(stateOf(line('checks')), feedback).state;
  assert.deepEqual([waited.tasks[0]?.stage, activityOf(waited, ID)?.approval], ['Build', undefined]);
});

test('an epic whose approval is merging is not moved by its children (#1240)', () => {
  const goal: Task = { ...TASK, item: { ...ITEM, epic: { follows: 'behind', switchAt: 'Build', deleteActivity: false } } };
  const child: Task = { ...TASK, item: { ...ITEM, itemId: 'board:item2', id: '2', parent: ID }, stage: 'Build' };
  const next = reduce(stateOf(line('checks'), [goal, child]), { type: 'tick' }).state;
  assert.equal(next.tasks.find((t) => t.item.itemId === ID)?.stage, 'Split');
});

test('decompositionPr adds the PR to the task once, and nothing to a task that left (#1240)', () => {
  const event: HiveEvent = { type: 'decompositionPr', taskId: ID, url: URL };
  const twice = reduce(reduce(stateOf(), event).state, event).state;
  assert.deepEqual(prsOf(twice, ID), [{ url: URL, state: 'open' }]);
  const state = stateOf();
  assert.equal(reduce(state, { ...event, taskId: 'board:gone' }).state, state);
});

test('the log names the PRs by number and where each is, never a link (#1240)', () => {
  const refused: ApprovalMerge = { state: 'refused', prs: [{ ...line('merged').prs[0]! }, { url: 'https://github.com/o/r/pull/8', method: 'merge', head: 'b'.repeat(40), state: 'refused', refusal: 'conflict' }] };
  assert.match(describeEvent(merging(refused)), /^approvalMerge activity=\S+ refused prs=#7=merged,#8=conflict$/);
  assert.equal(describeEvent({ type: 'decompositionPr', taskId: ID, url: URL }), 'decompositionPr #board:item1 #7');
});
