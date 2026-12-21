import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { initialState } from '../src/orchestrator.js';
import { registerApprovalRoutes } from '../src/server-approval.js';
import type { TaskRouteDeps } from '../src/server-tasks.js';
import type { Activity, ApprovalMergePr, HiveEvent, Stage, State, Task, TaskApproval, TaskPr, Transition, WaitCondition } from '../src/types.js';
import { approvalsOf, readyHosts } from './fixtures/approvals.js';
import { activityIdOf, withWork } from './fixtures/work.js';
import { flowed } from './fixtures/main-flow.js';

// The approval routes (#268) alone over a hand-built state, as server-decomposition.test.ts registers them: every dispatched event is recorded
// rather than reduced.

const SINCE = '2026-11-06T10:00:00.000Z';
const TASK: Task = { item: { itemId: 'board:I1', id: '1', title: 'Pick the port', body: '', url: '' }, stage: 'Brainstorm', boardColumn: '', auto: true, workspace: 'hive' };
const STAGES: Stage[] = [{ name: 'Brainstorm', from: {}, prompt: '/brainstorm', approval: true, onApprove: ['createTasks'], verdicts: ['spike', 'task'] }, { name: 'Spike', from: {}, prompt: '/spike' }];
// #693: only a routed verdict leaves Brainstorm; no approved transition
const ROUTED_ONLY: Transition[] = [{ from: 'Brainstorm', to: 'Spike', when: 'verdict', verdict: 'spike' }];

// #784: the Comb the approve gate reads, and the result a pending decomposition sits in
interface Setup { comb?: { sources: { name?: string; type: string }[]; hiveSource?: boolean; workspaces?: [] }; result?: Record<string, unknown>; task?: Task; stages?: Stage[]; work?: Partial<Activity>; prs?: TaskPr[] }

async function routes(t: TestContext, approval: TaskApproval, { comb = { sources: [] }, result, task = TASK, stages = STAGES, work = {}, prs = [] }: Setup = {}) {
  const state: State = withWork({ ...initialState(0), ...flowed(stages, ROUTED_ONLY), tasks: [task] }, task.item.itemId, { approval, ...work }, { prs, ...(result === undefined ? {} : { result }) });
  const events: HiveEvent[] = [];
  const app = express();
  app.use(express.json());
  const dispatch = async (event: HiveEvent): Promise<never[]> => { events.push(event); return []; };
  registerApprovalRoutes(app, { requireLive: (() => ({ state, runtime: { config: { comb } } })) as unknown as TaskRouteDeps['requireLive'], dispatch, approvals: approvalsOf(() => state, comb, dispatch, readyHosts().hosts) });
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/activities/${encodeURIComponent(activityIdOf(task.item.itemId))}`;
  return { base, events };
}

const post = (url: string): Promise<Response> => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

test('approve answers ok on a stage with only routed verdicts and no approved transition when the approval holds a routed verdict; with none, or an unrouted one, 409 (#693)', async (t) => {
  const routed = await routes(t, { since: SINCE, verdict: 'spike' });
  const ok = await post(`${routed.base}/approve`);
  assert.deepEqual([ok.status, await ok.json(), routed.events.map((e) => e.type)], [200, { ok: true }, ['approve']]);
  for (const approval of [{ since: SINCE }, { since: SINCE, verdict: 'task' }]) {
    const stuck = await routes(t, approval);
    const res = await post(`${stuck.base}/approve`);
    assert.deepEqual([res.status, await res.json(), stuck.events], [409, { error: 'nenhuma transição sai desta etapa ao aprovar' }, []], JSON.stringify(approval));
  }
});

test('approve refuses 409 a pending decomposition in a Comb with only the hive, since criar tarefas writes it; with the hive off and no GitHub source it approves as before (#784)', async (t) => {
  const approval = { since: SINCE, verdict: 'spike' }; // a routed verdict, so the stage has an exit (#693)
  const result = { decomposition: 'decomposition.md' };
  const hiveOnly = await routes(t, approval, { comb: { sources: [], hiveSource: true }, result });
  const refused = await post(`${hiveOnly.base}/approve`);
  assert.deepEqual([refused.status, await refused.json(), hiveOnly.events], [409, { error: 'a decomposição ainda não foi escrita: use o botão de criar' }, []]);
  const off = await routes(t, approval, { comb: { sources: [], hiveSource: false }, result });
  const ok = await post(`${off.base}/approve`);
  assert.deepEqual([ok.status, off.events.map((e) => e.type)], [200, ['approve']]);
});

const JIRA_TASK: Task = { ...TASK, item: { ...TASK.item, itemId: 'tickets:10001', id: 'ABC-1', source: 'tickets' } };

test('approve refuses 409 a pending decomposition of a Jira goal in a Comb with only that Jira source, and approves once it is written; a goal from elsewhere approves plain (#832)', async (t) => {
  const approval = { since: SINCE, verdict: 'spike' }; // a routed verdict, so the stage has an exit (#693)
  const comb = { sources: [{ name: 'tickets', type: 'jira' }], hiveSource: false };
  const pending = { decomposition: 'decomposition.md' };
  const held = await routes(t, approval, { comb, result: pending, task: JIRA_TASK });
  const refused = await post(`${held.base}/approve`);
  assert.deepEqual([refused.status, await refused.json(), held.events], [409, { error: 'a decomposição ainda não foi escrita: use o botão de criar' }, []]);
  const written = await routes(t, approval, { comb, result: { ...pending, decompositionIssues: { done: 10001 } }, task: JIRA_TASK });
  assert.deepEqual([(await post(`${written.base}/approve`)).status, written.events.map((e) => e.type)], [200, ['markEpic', 'approve']], 'as its write would have ended it (#1240)');
  const other = await routes(t, approval, { comb, result: pending });
  assert.deepEqual([(await post(`${other.base}/approve`)).status, other.events.map((e) => e.type)], [200, ['approve']]);
});

const CLICKUP_TASK: Task = { ...TASK, item: { ...TASK.item, itemId: 'sprint:86a1', id: 'CU-86a1', source: 'sprint' } };

test('approve refuses 409 a pending decomposition of a ClickUp goal in a Comb with only that ClickUp source, and approves once done is recorded as its own id (#1260)', async (t) => {
  const approval = { since: SINCE, verdict: 'spike' }; // a routed verdict, so the stage has an exit (#693)
  const comb = { sources: [{ name: 'sprint', type: 'clickup' }], hiveSource: false };
  const pending = { decomposition: 'decomposition.md' };
  const held = await routes(t, approval, { comb, result: pending, task: CLICKUP_TASK });
  const refused = await post(`${held.base}/approve`);
  assert.deepEqual([refused.status, await refused.json(), held.events], [409, { error: 'a decomposição ainda não foi escrita: use o botão de criar' }, []]);
  const written = await routes(t, approval, { comb, result: { ...pending, decompositionIssues: { done: '86a1' } }, task: CLICKUP_TASK });
  const ok = await post(`${written.base}/approve`);
  assert.deepEqual([ok.status, written.events.at(-1)?.type], [200, 'approve']);
});

test('approve takes a pending decomposition plain in a stage that creates no tasks (#1240)', async (t) => {
  const stages = STAGES.map((s) => (s.name === 'Brainstorm' ? { ...s, onApprove: [] } : s));
  const plain = await routes(t, { since: SINCE, verdict: 'spike' }, { comb: { sources: [], hiveSource: true }, result: { decomposition: 'decomposition.md' }, stages });
  assert.deepEqual([(await post(`${plain.base}/approve`)).status, plain.events.map((e) => e.type)], [200, ['approve']]);
});

const PR = 'https://github.com/acme/app/pull/7';
const MERGES: Stage[] = STAGES.map((s) => (s.name === 'Brainstorm' ? { ...s, onApprove: ['merge'] } : s));
const OPEN: TaskPr[] = [{ url: PR, state: 'open' }];
const heads = { [PR]: 'a'.repeat(40) };
const send = (url: string, body: unknown): Promise<Response> => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('approve on a stage that merges answers once the merge has started, at the method sent; a malformed methods is 400 and starts nothing (#1240)', async (t) => {
  const s = await routes(t, { since: SINCE, verdict: 'spike' }, { stages: MERGES, prs: OPEN });
  assert.equal((await send(`${s.base}/approve`, { methods: { 'acme/app': 'fast' } })).status, 400);
  assert.deepEqual(s.events, []);
  const unseen = await send(`${s.base}/approve`, { methods: { 'acme/app': 'merge' } });
  assert.deepEqual([unseen.status, await unseen.json(), s.events], [409, { error: 'o PR #7 tem commits que a lista não mostrou' }, []]);
  const ok = await send(`${s.base}/approve`, { methods: { 'acme/app': 'merge' }, heads });
  assert.deepEqual([ok.status, await ok.json()], [200, { ok: true }]);
  assert.deepEqual(s.events[0], { type: 'approvalMerge', activityId: activityIdOf(TASK.item.itemId), since: SINCE, merge: { state: 'running', prs: [{ url: PR, method: 'merge', head: 'a'.repeat(40), state: 'queued' }] } });
});

test('while an approval merges, approve is 409, and so is a feedback once the host is taking a merge (#1240)', async (t) => {
  const merging = (state: ApprovalMergePr['state']): TaskApproval => ({ since: SINCE, verdict: 'spike', merge: { state: 'running', prs: [{ url: PR, method: 'squash', head: 'a'.repeat(40), state }] } });
  const exits: Setup = { stages: MERGES, prs: OPEN, comb: { sources: [], workspaces: [] } };
  const words = { error: 'a aprovação está mergeando os PRs da tarefa' };
  const busy = await routes(t, merging('merging'), exits);
  for (const [path, body] of [['approve', {}], ['feedback', { text: 'no', start: false }]] as const) {
    const res = await send(`${busy.base}/${path}`, body);
    assert.deepEqual([res.status, await res.json(), busy.events], [409, words, []], path);
  }
  const waiting = await routes(t, merging('checks'), exits);
  assert.equal((await send(`${waiting.base}/feedback`, { text: 'no', start: false })).status, 200);
});

test('approve on a wait that merges is 409 naming the conditions still to pass, and starts the merge once they have (#1240)', async (t) => {
  const stages: Stage[] = [{ name: 'Brainstorm', from: {}, action: 'wait', conditions: ['approval', 'ci', 'reviews', 'merge'], onApprove: ['merge'] }, ...STAGES.slice(1)];
  const at = (passed: WaitCondition[]): Setup => ({ stages, prs: OPEN, work: { wait: { stage: 'Brainstorm', since: SINCE, passed } } });
  const held = await routes(t, { since: SINCE }, at(['reviews']));
  const res = await send(`${held.base}/approve`, {});
  assert.deepEqual([res.status, await res.json(), held.events], [409, { error: 'falta passar: ci' }, []]);
  const ready = await routes(t, { since: SINCE }, at(['reviews', 'ci']));
  assert.equal((await send(`${ready.base}/approve`, { heads })).status, 200);
  assert.equal(ready.events[0]?.type, 'approvalMerge');
});

test('feedback withdraws an approval whose merge waits for checks, also when CI was taken back under it (#1240, #1268)', async (t) => {
  const stages: Stage[] = [{ name: 'Brainstorm', from: {}, action: 'wait', conditions: ['approval', 'ci'], onApprove: ['merge'] }, ...STAGES.slice(1)];
  const merge: TaskApproval['merge'] = { state: 'running', prs: [{ url: PR, method: 'squash', head: 'a'.repeat(40), state: 'checks' }] };
  const s = await routes(t, { since: SINCE, merge }, { stages, prs: OPEN, comb: { sources: [], workspaces: [] }, work: { wait: { stage: 'Brainstorm', since: SINCE, passed: [] } } });
  assert.equal((await send(`${s.base}/feedback`, { text: 'no', start: false })).status, 200);
  assert.deepEqual(s.events.map((e) => e.type), ['feedback']);
});

test('approve on a wait that creates and merges with nowhere to write its decomposition is 409 naming what still holds the merge (#1268)', async (t) => {
  const stages: Stage[] = [{ name: 'Brainstorm', from: {}, action: 'wait', conditions: ['approval', 'ci'], onApprove: ['createTasks', 'merge'] }, ...STAGES.slice(1)];
  const s = await routes(t, { since: SINCE }, { stages, prs: OPEN, comb: { sources: [], hiveSource: false }, result: { decomposition: 'decomposition.md' }, work: { wait: { stage: 'Brainstorm', since: SINCE, passed: [] } } });
  const res = await send(`${s.base}/approve`, { heads });
  assert.deepEqual([res.status, await res.json(), s.events], [409, { error: 'falta passar: ci' }, []]);
});

test('GET …/approval/merge lists the PRs an approval would merge with their methods; 409 on a task awaiting nothing (#1240)', async (t) => {
  const s = await routes(t, { since: SINCE }, { stages: MERGES, prs: OPEN });
  assert.deepEqual(await (await fetch(`${s.base}/approval/merge`)).json(), { prs: [{ url: PR, methods: ['squash', 'merge'], head: 'a'.repeat(40) }] });
  const none = await routes(t, { since: SINCE }, { stages: MERGES, work: { approval: undefined } });
  assert.equal((await fetch(`${none.base}/approval/merge`)).status, 409);
});

test('approve and feedback on a plain wait are 409 naming what still holds it, and both answer once it passes (#1268)', async (t) => {
  const stages: Stage[] = [{ name: 'Brainstorm', from: {}, action: 'wait', conditions: ['approval', 'ci', 'merge'] }, ...STAGES.slice(1)];
  const at = (passed: WaitCondition[]): Setup => ({ stages, prs: OPEN, comb: { sources: [], workspaces: [] }, work: { wait: { stage: 'Brainstorm', since: SINCE, passed } } });
  const presses = [['approve', {}], ['feedback', { text: 'no', start: false }]] as const;
  const held = await routes(t, { since: SINCE }, at(['ci']));
  for (const [path, body] of presses) {
    const res = await send(`${held.base}/${path}`, body);
    assert.deepEqual([res.status, await res.json(), held.events], [409, { error: 'falta passar: merge' }, []], path);
  }
  for (const [path, body] of presses) {
    const ready = await routes(t, { since: SINCE }, at(['ci', 'merge']));
    assert.equal((await send(`${ready.base}/${path}`, body)).status, 200, path);
    assert.deepEqual(ready.events.map((e) => e.type), [path]);
  }
});
