import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { initialState } from '../src/orchestrator.js';
import { registerPriorityRoute } from '../src/server-priority.js';
import type { TaskRouteDeps } from '../src/server-tasks.js';
import type { Activity, HiveEvent, State, Task } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { withWork } from './fixtures/work.js';

// POST /tasks/:id/priority (#1394) alone over a state: every dispatched event is recorded rather than reduced.
const ID = 'board:1';
const TASK: Task = { item: { itemId: ID, id: '1', title: 'Task 1', body: '', url: '', source: 'board' }, stage: 'dev', boardColumn: 'Ready', auto: true };

async function route(t: TestContext, task: Task = TASK, work?: Partial<Activity>) {
  const idle: State = { ...initialState(0), ...flowed([{ name: 'dev', from: { board: ['Ready'] }, prompt: 'x' }]), tasks: [task] };
  const state = work === undefined ? idle : withWork(idle, ID, work);
  const events: HiveEvent[] = [];
  const app = express();
  app.use(express.json());
  const dispatch = async (event: HiveEvent): Promise<never[]> => { events.push(event); return []; };
  registerPriorityRoute(app, { requireLive: (() => ({ state })) as unknown as TaskRouteDeps['requireLive'], dispatch });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const post = async (id: string, body: unknown): Promise<{ status: number; body: unknown }> => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/tasks/${encodeURIComponent(id)}/priority`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { post, events };
}

test('POST /tasks/:id/priority dispatches one setPriority per move and answers ok (#1394)', async (t) => {
  const { post, events } = await route(t);
  for (const to of ['first', 'last', 'normal'] as const) assert.deepEqual(await post(ID, { to }), { status: 200, body: { ok: true } });
  assert.deepEqual(events, (['first', 'last', 'normal'] as const).map((to) => ({ type: 'setPriority', taskId: ID, to })));
});

test('POST /tasks/:id/priority answers 404 for an unknown task and 400 for any other move, dispatching nothing (#1394)', async (t) => {
  const { post, events } = await route(t);
  assert.deepEqual(await post('board:nope', { to: 'first' }), { status: 404, body: { error: 'tarefa desconhecida' } });
  for (const body of [{}, { to: 'top' }, { to: 1 }]) assert.deepEqual(await post(ID, body), { status: 400, body: { error: 'to must be one of: first, last, normal' } });
  assert.deepEqual(events, []);
});

test('POST /tasks/:id/priority answers 409 for a running task, one leaving, one outside the flow and an epic (#1394)', async (t) => {
  const { stage: _stage, ...outside } = TASK;
  const epic: Task = { ...TASK, item: { ...TASK.item, epic: { follows: 'behind', switchAt: 'dev', deleteActivity: false } } };
  const cases: [Task, Partial<Activity> | undefined, string][] = [
    [TASK, { workerId: 'w1' }, 'tarefa já está executando'],
    [{ ...TASK, leaving: true }, undefined, 'tarefa saindo da source'],
    [outside, undefined, 'the task is outside the flow: move it into a stage first'],
    [epic, undefined, 'an epic follows its children and takes no priority'],
  ];
  for (const [task, work, error] of cases) {
    const { post, events } = await route(t, task, work);
    assert.deepEqual(await post(ID, { to: 'first' }), { status: 409, body: { error } });
    assert.deepEqual(events, []);
  }
});
