import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Response } from 'express';
import { activityOf, prsOf } from '../src/activities.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { countMerged, markMerged, type PrTarget } from '../src/server-pr.js';
import type { ApproveAction, HiveEvent, Stage, State, Task, Transition } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { approvalsOf } from './fixtures/approvals.js';
import { withWork } from './fixtures/work.js';

// markMerged over the real reducer (#1182): which approval the Hive's own merge answers once the merge itself can move the task.

const ID = 'local:1';
const PR = 'https://github.com/acme/app/pull/7';
const SINCE = '2026-12-15T09:00:00.000Z';
const TASK: Task = { item: { itemId: ID, id: 'HIVE-1', title: 'Task 1', body: '', url: '' }, stage: 'PR', boardColumn: '', auto: true, created: true, workspace: 'hive' };
const RELEASE: Stage = { name: 'Release', from: {}, action: 'wait', conditions: ['approval'] };
const DONE: Stage = { name: 'Done', from: {} };

// Task 1 waiting in PR on `conditions`, its one PR open; an approval it checks merges (#1240) unless `onApprove` says otherwise
function waiting(conditions: Stage['conditions'] & object, transitions: Transition[], onApprove: ApproveAction[] = ['merge']): State {
  const asked = conditions.includes('approval') ? { onApprove } : {};
  const flow = flowed([{ name: 'PR', from: {}, action: 'wait', conditions, ...asked }, RELEASE, DONE], [...transitions, { from: 'Release', to: 'Done', when: 'passed' }]);
  const work = { wait: { stage: 'PR', since: SINCE, passed: [] }, ...(conditions.includes('approval') ? { approval: { since: SINCE } } : {}) };
  return withWork({ ...initialState(1), signal: 'red', workspaces: ['hive'], ...flow, tasks: [TASK] }, ID, work, { prs: [{ url: PR, state: 'open' }] });
}

type Deps = Parameters<typeof countMerged>[0];
async function merge(state: State, task: Task = TASK, run = (deps: Deps): Promise<void> => markMerged(deps, {} as Response, PR, task)): Promise<{ state: State; events: HiveEvent['type'][] }> {
  let live = state;
  const events: HiveEvent['type'][] = [];
  const comb = { sources: [], hiveSource: true };
  const dispatch = async (event: HiveEvent): Promise<never[]> => { events.push(event.type); live = reduce(live, event).state; return []; };
  const deps = {
    requireLive: () => ({ state: live, runtime: { config: { comb } } }), dispatch, approvals: approvalsOf(() => live, comb, dispatch),
    log: { info: () => {} }, notifyPrReview: () => {},
  } as unknown as Deps;
  await run(deps);
  return { state: live, events };
}
const at = (state: State): unknown[] => [state.tasks[0]?.stage, activityOf(state, ID)?.approval !== undefined];

test('the Hive\'s merge on a wait checking approval and merge answers both and fires passed (#1182)', async () => {
  const { state, events } = await merge(waiting(['approval', 'merge'], [{ from: 'PR', to: 'Done', when: 'passed' }]));
  assert.deepEqual([state.tasks[0]?.stage, events], ['Done', ['prStates', 'approve']]);
});

test('a merge that moves the task leaves the next wait\'s approval pending, by merged or by the passed of a merge-only wait (#1182)', async () => {
  const merged = await merge(waiting(['approval', 'merge'], [{ from: 'PR', to: 'Release', when: 'merged' }]));
  assert.deepEqual([at(merged.state), merged.events], [['Release', true], ['prStates']]);
  const passed = await merge(waiting(['merge'], [{ from: 'PR', to: 'Release', when: 'passed' }]));
  assert.deepEqual([at(passed.state), passed.events], [['Release', true], ['prStates']]);
});

test('a poll that read the merge first and moved the task to another wait leaves that one pending too (#1182)', async () => {
  const moved = reduce(waiting(['approval', 'merge'], [{ from: 'PR', to: 'Release', when: 'merged' }]), { type: 'prStates', states: [{ url: PR, state: 'merged' }] }).state;
  assert.deepEqual(at(moved), ['Release', true]);
  const { state, events } = await merge(moved); // the task as the merge route read it, still in PR
  assert.deepEqual([at(state), events], [['Release', true], ['prStates']]);
});

test('a merge click on a PR the Hive already holds merged approves nothing: the wait that merge moved the task to stays pending (#1182)', async () => {
  const moved = reduce(waiting(['merge'], [{ from: 'PR', to: 'Release', when: 'passed' }]), { type: 'prStates', states: [{ url: PR, state: 'merged' }] }).state;
  const answers: unknown[] = [];
  const found = { url: PR, state: moved, task: moved.tasks[0] } as PrTarget;
  const { state, events } = await merge(moved, TASK, (deps) => countMerged(deps, { json: (body: unknown) => answers.push(body) } as unknown as Response, found));
  assert.deepEqual([at(state), events, answers], [['Release', true], [], [{ ok: true }]]);
});

// Task 1 awaiting approval in Split, its stage doing `onApprove`, its one PR open
function splitting(onApprove: ApproveAction[], result: Record<string, unknown> = {}): State {
  const flow = flowed([{ name: 'PR', from: {}, prompt: '/hive:decomposition', approval: true, onApprove }, DONE], [{ from: 'PR', to: 'Done', when: 'approved' }]);
  return withWork({ ...initialState(0), signal: 'red', workspaces: ['hive'], ...flow, tasks: [TASK] }, ID, { approval: { since: SINCE } }, { prs: [{ url: PR, state: 'open' }], result });
}

test('a merge by hand keeps a task with tasks still to create awaiting, its PR recorded merged; once they are created the merge ends the stage (#1240)', async () => {
  const pending = { decomposition: 'd.md' };
  const held = await merge(splitting(['createTasks', 'merge'], pending));
  assert.deepEqual([at(held.state), held.events, prsOf(held.state, ID)[0]?.state], [['PR', true], ['prStates'], 'merged']);
  const written = await merge(splitting(['createTasks', 'merge'], { ...pending, decompositionIssues: { done: 3 } }));
  assert.deepEqual([at(written.state), written.events], [[undefined, false], ['prStates', 'closeTask']], 'a local goal with its tree on GitHub closes');
});

test('a merge by hand approves nothing in a stage whose approval does not merge, an approval stage or a wait (#1240)', async () => {
  for (const state of [splitting([]), splitting(['createTasks']), waiting(['approval', 'merge'], [{ from: 'PR', to: 'Done', when: 'passed' }], [])]) {
    const kept = await merge(state);
    assert.deepEqual([at(kept.state), kept.events], [['PR', true], ['prStates']]);
  }
});
