import type { ApprovalMerge, Stage, State, Task, TaskApproval, TaskPr, WaitCondition } from '../../src/types';
import { initialState } from '../../src/orchestrator';
import { flowed } from '../fixtures/main-flow.js';
import { withWork } from '../fixtures/work';

// A task awaiting approval in the one stage of its flow (#1240), for the places that say and do what approving it does.
export const SINCE = '2026-12-19T10:00:00.000Z';
export const AWAITED: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: 'https://github.com/acme/app/issues/1', source: 'board' }, stage: 'split', boardColumn: 'Ready', auto: true, workspace: 'hive' };
export const ACTIVITY_ID = 'a-I1';
export const APP_PR = 'https://github.com/acme/app/pull/517';
export const DOCS_PR = 'https://github.com/acme/docs/pull/88';

export interface Awaiting {
  task?: Task; onApprove?: Stage['onApprove']; prs?: TaskPr[]; merge?: ApprovalMerge; approval?: Partial<TaskApproval>; result?: Record<string, unknown>; syncs?: State['syncs'];
  wait?: { conditions: WaitCondition[]; passed: WaitCondition[] }; // the stage is a wait on these
}
export const openPr = (...urls: string[]): TaskPr[] => urls.map((url) => ({ url, state: 'open' }));
export function awaitingState({ task = AWAITED, onApprove = ['merge'], prs = openPr(APP_PR, DOCS_PR), merge, approval = {}, result = {}, syncs = { board: {} }, wait }: Awaiting = {}): State {
  const asks: Partial<Stage> = wait === undefined ? { prompt: '/x', approval: true } : { action: 'wait', conditions: wait.conditions };
  const flow = flowed([{ name: 'split', from: { board: ['Ready'] }, ...asks, onApprove }], [{ from: 'split', to: 'end', when: wait === undefined ? 'approved' : 'passed' }, { from: 'split', to: 'split', when: 'feedback' }]);
  const work = { approval: { since: SINCE, ...approval, ...(merge === undefined ? {} : { merge }) }, ...(wait === undefined ? {} : { wait: { stage: 'split', since: SINCE, passed: wait.passed } }) };
  return withWork({ ...initialState(1), workspaces: ['hive'], ...flow, syncs, tasks: [task] }, task.item.itemId, work, { prs, result });
}
const HEAD = 'a'.repeat(40);
/** A run over the two PRs: the first merged, the second as given. */
export const runOf = (state: ApprovalMerge['state'], second: Partial<ApprovalMerge['prs'][number]>): ApprovalMerge => ({
  state, prs: [{ url: APP_PR, method: 'squash', head: HEAD, state: 'merged' }, { url: DOCS_PR, method: 'merge', head: HEAD, state: 'queued', ...second }],
});
