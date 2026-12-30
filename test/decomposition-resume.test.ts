import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resumeWritten } from '../src/decomposition-resume.js';
import { type MergePress, PRESS_MESSAGE } from '../src/merge-step.js';
import { initialState } from '../src/orchestrator.js';
import type { Refusal } from '../src/server-tasks.js';
import type { ApprovalMerge, Stage, State, Task } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { activityIdOf, withWork } from './fixtures/work.js';

// A press on the create dialog once everything is written (#1352), over a saved state and an approval that only records its press.

const ID = 'board:I7';
const SINCE = '2026-12-30T10:00:00.000Z';
const PR = 'https://github.com/acme/docs/pull/300';
const HEAD = 'a'.repeat(40);
const DONE = { decomposition: 'decomposition.md', decompositionIssues: { done: 7, pr: 300 } };
const TASK: Task = { item: { itemId: ID, id: '7', title: 'Site', body: '', url: 'https://github.com/acme/site/issues/7', source: 'board' }, stage: 'goal', boardColumn: 'Goals', auto: true, workspace: 'hive' };

interface Setup { onApprove?: Stage['onApprove']; result?: Record<string, unknown>; merge?: ApprovalMerge; awaiting?: false; inWait?: true; noExit?: true; held?: Refusal; body?: unknown }
async function press({ onApprove = ['createTasks', 'merge'], result = DONE, merge, awaiting, inWait, noExit, held, body = { source: 'board', column: 'Backlog', heads: { [PR]: HEAD } } }: Setup = {}) {
  const asks: Partial<Stage> = inWait === true ? { action: 'wait', conditions: ['approval', 'ci'] } : { prompt: '/x', approval: true };
  const stages: Stage[] = [{ name: 'goal', from: { board: ['Goals'] }, ...asks, onApprove }, { name: 'spec', from: { board: ['Backlog'] } }];
  const work = {
    ...(awaiting === false ? {} : { approval: { since: SINCE, ...(merge === undefined ? {} : { merge }) } }), ...(inWait === true ? { wait: { stage: 'goal', since: SINCE, passed: [] } } : {}),
  };
  const state: State = withWork({ ...initialState(0), ...flowed(stages, noExit === true ? [] : [{ from: 'goal', to: 'spec', when: 'approved' }]), tasks: [TASK] }, ID, work, { result, prs: [{ url: PR, state: 'open' }] });
  const pressed: (MergePress | undefined)[] = [];
  const approvals = { finish: async (_id: string, asked?: MergePress) => { pressed.push(asked); return held; } };
  return { answer: await resumeWritten({ approvals }, state, activityIdOf(ID), body), pressed };
}

test('written, the press only ends the approval, with the methods and heads it names (#1352)', async () => {
  assert.deepEqual(await press(), { answer: { ok: true }, pressed: [{ methods: {}, heads: { [PR]: HEAD } }] });
  const refused: ApprovalMerge = { state: 'refused', prs: [{ url: PR, method: 'merge', head: HEAD, state: 'refused', refusal: 'conflict' }] };
  assert.deepEqual((await press({ merge: refused })).answer, { ok: true }, 'a refused merge starts again');
  const held = { status: 409, message: 'o PR #300 tem commits que a lista não mostrou' };
  assert.deepEqual((await press({ held })).answer, { ...held, code: 'merge' });
});

test('with a merge running, or a condition of the wait to pass, it answers ok and starts nothing (#1352)', async () => {
  const merge: ApprovalMerge = { state: 'running', prs: [{ url: PR, method: 'merge', head: HEAD, state: 'merging' }] };
  assert.deepEqual(await press({ merge }), { answer: { ok: true }, pressed: [] });
  assert.deepEqual(await press({ inWait: true }), { answer: { ok: true }, pressed: [] });
  assert.deepEqual(await press({ inWait: true, onApprove: ['createTasks'] }), { answer: { ok: true }, pressed: [] });
});

test('a malformed press is a 400, and a stage with no way out on approval a 409; neither ends anything (#1352)', async () => {
  assert.deepEqual(await press({ body: { heads: { [PR]: 'x' } } }), { answer: { status: 400, message: PRESS_MESSAGE }, pressed: [] });
  assert.deepEqual(await press({ noExit: true }), { answer: { status: 409, message: 'nenhuma transição sai desta etapa ao aprovar' }, pressed: [] });
});

test('any other request is not its own: not written yet, no longer awaiting, or a stage that creates no tasks (#1352)', async () => {
  for (const setup of [{ result: { ...DONE, decompositionIssues: { design: 7, '1': 101 } } }, { awaiting: false }, { onApprove: ['merge'] }, { onApprove: [] }] satisfies Setup[]) {
    assert.deepEqual(await press(setup), { answer: undefined, pressed: [] }, JSON.stringify(setup));
  }
});
