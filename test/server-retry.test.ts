import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { initialState } from '../src/orchestrator.js';
import { registerDismissErrorRoute, registerPrUnlinkRoute, registerRetryRoute } from '../src/server-retry.js';
import type { TaskRouteDeps } from '../src/server-tasks.js';
import { transitionKey } from '../src/transitions.js';
import type { Activity, HiveEvent, Item, Stage, State, Task, Transition } from '../src/types.js';
import { withWork } from './fixtures/work.js';
import { flowed } from './fixtures/main-flow.js';

// POST /tasks/:id/retry (#915) and /dismiss-error (#354) alone over a state: every dispatched event is recorded rather than reduced.

const ID = 'board:1';
const item: Item = { itemId: ID, id: '1', title: 'Task 1', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' };
const TASK: Task = { item, stage: 'checks', boardColumn: 'Checks', auto: true, workspace: 'hive' };
const STAGES: Stage[] = [
  { name: 'checks', from: { board: ['Checks'] }, action: 'commands', commands: ['build'] },
  { name: 'fix', from: { board: ['Fix'] }, prompt: '/fix {url}' },
];
const RETRY: Transition = { from: 'checks', to: 'fix', when: 'verdict', verdict: 'failed', maxTries: 3 };
const HALTED: Partial<Activity> = { stopped: true, error: 'tries out: verdict:failed · 3', tries: { [transitionKey(RETRY)]: 3 } };

interface Setup { work?: Partial<Activity>; transitions?: Transition[]; task?: Task }

async function route(t: TestContext, { work = HALTED, transitions = [RETRY], task = TASK }: Setup = {}) {
  const state: State = withWork({ ...initialState(0), ...flowed(STAGES, transitions), tasks: [task] }, ID, work);
  const events: HiveEvent[] = [];
  const app = express();
  const dispatch = async (event: HiveEvent): Promise<never[]> => { events.push(event); return []; };
  const deps = { requireLive: (() => ({ state })) as unknown as TaskRouteDeps['requireLive'], dispatch };
  registerRetryRoute(app, deps);
  registerDismissErrorRoute(app, deps);
  const server = app.listen(0);
  t.after(() => server.close());
  const post = async (id: string, action = 'retry'): Promise<{ status: number; body: unknown }> => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/tasks/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    return { status: res.status, body: await res.json() };
  };
  return { post, events };
}

test('POST /tasks/:id/retry dispatches one retry for a task stopped with TRIES_OUT and answers ok (#915)', async (t) => {
  const { post, events } = await route(t);
  assert.deepEqual(await post(ID), { status: 200, body: { ok: true } });
  assert.deepEqual(events, [{ type: 'retry', taskId: ID }]);
});

test('POST /tasks/:id/retry answers 404 for an unknown task and 409 when it is missing, not out of tries, its transition is gone or a run holds it, dispatching nothing (#915)', async (t) => {
  const unknown = await route(t);
  assert.equal((await unknown.post('board:nope')).status, 404);
  assert.deepEqual(unknown.events, []);
  const cases: [string, Setup][] = [
    ['tarefa não parou por falta de tentativas', { work: { ...HALTED, error: 'no transition: verdict:failed' } }],
    ['tarefa não parou por falta de tentativas', { work: {} }],
    ['a transição que esgotou as tentativas não existe mais', { transitions: [] }],
    ['tarefa já está executando', { work: { ...HALTED, workerId: 'w1' } }],
  ];
  for (const [error, setup] of cases) {
    const refused = await route(t, setup);
    assert.deepEqual(await refused.post(ID), { status: 409, body: { error } });
    assert.deepEqual(refused.events, []);
  }
});

test('POST /tasks/:id/dismiss-error dispatches one dismissError for a task with an error, out of tries included, and answers ok (#354)', async (t) => {
  const { post, events } = await route(t);
  assert.deepEqual(await post(ID, 'dismiss-error'), { status: 200, body: { ok: true } });
  assert.deepEqual(events, [{ type: 'dismissError', taskId: ID }]);
});

test('POST /tasks/:id/dismiss-error lets an idle epic through, which retry still refuses (#354, #31)', async (t) => {
  const epic: Task = { ...TASK, item: { ...item, epic: { follows: 'behind', switchAt: 'fix', deleteActivity: false } } };
  const { post, events } = await route(t, { task: epic });
  assert.deepEqual(await post(ID, 'dismiss-error'), { status: 200, body: { ok: true } });
  assert.deepEqual(await post(ID), { status: 409, body: { error: 'tarefa já está executando' } });
  assert.deepEqual(events, [{ type: 'dismissError', taskId: ID }]);
});

test('POST /tasks/:id/dismiss-error answers 404 for an unknown task and 409 when it is missing, a run holds it or it has no error, dispatching nothing (#354)', async (t) => {
  const unknown = await route(t);
  assert.equal((await unknown.post('board:nope', 'dismiss-error')).status, 404);
  assert.deepEqual(unknown.events, []);
  const cases: [string, Setup][] = [
    ['tarefa já está executando', { work: { ...HALTED, workerId: 'w1' } }],
    ['tarefa não tem erro', { work: { stopped: true } }],
  ];
  for (const [error, setup] of cases) {
    const refused = await route(t, setup);
    assert.deepEqual(await refused.post(ID, 'dismiss-error'), { status: 409, body: { error } });
    assert.deepEqual(refused.events, []);
  }
});

// POST /tasks/:id/prs/unlink (#1082) over a task holding one PR: the issue's placeholder link
const PR = 'https://github.com/a/b/pull/9';

async function unlinkRoute(t: TestContext) {
  const state: State = withWork({ ...initialState(0), tasks: [TASK] }, ID, {}, { prs: [{ url: PR, state: 'open' }] });
  const events: HiveEvent[] = [];
  const app = express();
  app.use(express.json());
  const dispatch = async (event: HiveEvent): Promise<never[]> => { events.push(event); return []; };
  registerPrUnlinkRoute(app, { requireLive: (() => ({ state })) as unknown as TaskRouteDeps['requireLive'], dispatch });
  const server = app.listen(0);
  t.after(() => server.close());
  const post = async (id: string, body: unknown): Promise<{ status: number; body: unknown }> => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/tasks/${encodeURIComponent(id)}/prs/unlink`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { post, events };
}

test('POST /tasks/:id/prs/unlink dispatches one prUnlinked for a PR the task holds and answers ok (#1082)', async (t) => {
  const { post, events } = await unlinkRoute(t);
  assert.deepEqual(await post(ID, { url: PR }), { status: 200, body: { ok: true } });
  assert.deepEqual(events, [{ type: 'prUnlinked', taskId: ID, url: PR }]);
});

test('POST /tasks/:id/prs/unlink answers 404 for an unknown task, 400 for a body without a string url and 409 for a url the task does not hold, dispatching nothing (#1082)', async (t) => {
  const { post, events } = await unlinkRoute(t);
  assert.deepEqual(await post('board:nope', { url: PR }), { status: 404, body: { error: 'tarefa desconhecida' } });
  assert.deepEqual(await post(ID, {}), { status: 400, body: { error: 'url must be a string' } });
  assert.deepEqual(await post(ID, { url: 9 }), { status: 400, body: { error: 'url must be a string' } });
  assert.deepEqual(await post(ID, { url: 'https://github.com/a/b/pull/10' }), { status: 409, body: { error: 'the task holds no PR with that url' } });
  assert.deepEqual(events, []);
});
