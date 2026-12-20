import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalMerges, approvalPrs, approveActions, createsPending, mergeOrder, missingConditions, pendingConditions } from '../src/on-approve.js';
import { initialState } from '../src/orchestrator.js';
import type { Stage, State, Task, TaskPr } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { withWork } from './fixtures/work.js';

// What approving a stage does (#1240), read from the stage, the task's result and its PRs.

const ID = 'local:1';
const TASK: Task = { item: { itemId: ID, id: 'HIVE-1', title: 'Task 1', body: '', url: '' }, stage: 'Split', boardColumn: '', auto: true, created: true, workspace: 'hive' };
const SPLIT: Stage = { name: 'Split', from: {}, prompt: '/hive:decomposition', approval: true, onApprove: ['createTasks', 'merge'] };
const PENDING = { decomposition: 'd.md' };
const pr = (repo: string, n: number, extra: Partial<TaskPr> = {}): TaskPr => ({ url: `https://github.com/acme/${repo}/pull/${n}`, state: 'open', ...extra });
const stateOf = (stage: Stage, result: Record<string, unknown> = {}, prs: TaskPr[] = [], work = {}): State =>
  withWork({ ...initialState(0), ...flowed([stage]), tasks: [TASK] }, ID, work, { result, prs });
const urls = (prs: TaskPr[]): string[] => prs.map((p) => p.url.split('/').slice(-3).join('/'));

test('a stage has its approve actions only while it asks for approval (#1240)', () => {
  assert.deepEqual(approveActions(SPLIT), ['createTasks', 'merge']);
  assert.deepEqual(approveActions({ ...SPLIT, approval: undefined }), []);
  assert.deepEqual(approveActions({ action: 'wait', conditions: ['approval', 'ci'], onApprove: ['merge'] }), ['merge']);
  assert.deepEqual(approveActions({ action: 'wait', conditions: ['ci'], onApprove: ['merge'] }), []);
  assert.deepEqual(approveActions(undefined), []);
});

test('tasks are to be created only where the stage asks, until the decomposition is written (#1240)', () => {
  assert.equal(createsPending(stateOf(SPLIT, PENDING), TASK), true);
  assert.equal(createsPending(stateOf(SPLIT, { ...PENDING, decompositionIssues: { done: 3 } }), TASK), false);
  assert.equal(createsPending(stateOf({ ...SPLIT, onApprove: ['merge'] }, PENDING), TASK), false);
  assert.equal(createsPending(stateOf(SPLIT), TASK), false);
  assert.equal(approvalMerges(stateOf(SPLIT), TASK), true);
  assert.equal(approvalMerges(stateOf({ ...SPLIT, onApprove: ['createTasks'] }), TASK), false);
});

test('the merge order is the decomposition\'s PR, then each repository\'s stack from its base up, open PRs only (#1240)', () => {
  const prs = [pr('app', 12, { slice: { k: 2, type: 'stacked' } }), pr('app', 11, { slice: { k: 1, type: 'stacked' } }), pr('app', 10, { state: 'merged' }), pr('docs', 4)];
  assert.deepEqual(urls(mergeOrder(prs)), ['app/pull/11', 'app/pull/12', 'docs/pull/4']);
  assert.deepEqual(urls(mergeOrder(prs, prs[3].url)), ['docs/pull/4', 'app/pull/11', 'app/pull/12']);
  assert.deepEqual(urls(approvalPrs(stateOf(SPLIT, { ...PENDING, decompositionIssues: { pr: 4, done: 3 } }, prs), TASK)), ['docs/pull/4', 'app/pull/11', 'app/pull/12']);
});

test('a wait that merges names the conditions still to pass, while a PR is open (#1240)', () => {
  const wait: Stage = { name: 'Split', from: {}, action: 'wait', conditions: ['approval', 'ci', 'reviews', 'merge'], onApprove: ['merge'] };
  const work = { wait: { stage: 'Split', since: '2026-12-19T10:00:00.000Z', passed: ['reviews' as const] } };
  assert.deepEqual(pendingConditions(stateOf(wait, {}, [pr('app', 1)], work), TASK), ['ci']);
  assert.deepEqual(pendingConditions(stateOf(wait, {}, [], work), TASK), []);
  assert.deepEqual(missingConditions(stateOf(wait, {}, [], work), TASK), ['ci'], 'before its PR opens too');
  assert.deepEqual(pendingConditions(stateOf({ ...wait, onApprove: [] }, {}, [pr('app', 1)], work), TASK), []);
});
