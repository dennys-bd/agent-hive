import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { localActivityId } from '../src/activities.js';
import { mountMcp } from '../src/mcp.js';
import { PROGRESS_PAIR_MESSAGE, PROGRESS_TEXT_MESSAGE, progressProblem, UPDATE_DESCRIPTION } from '../src/mcp-optional.js';
import { initialState } from '../src/orchestrator.js';
import { MCP_DEFAULTS, PROGRESS_TEXT_MAX } from '../src/types.js';
import type { Config, HiveEvent, OptionalTool, State, Task, Worker } from '../src/types.js';
import { fakeFacts } from './fakes.js';
import { activityIdOf, withLocal, withWork } from './fixtures/work.js';
import { fakeMachine } from './fake-machine.js';

test('progressProblem takes text alone and a valid pair; refuses an empty or blank text, one over the max, a line break, half a pair, done over total, total 0, a negative or non-integer number (F5F62API-3)', () => {
  assert.equal(progressProblem({ text: '  Reviewing the diff  ' }), undefined);
  assert.equal(progressProblem({ text: 'x'.repeat(PROGRESS_TEXT_MAX) }), undefined);
  assert.equal(progressProblem({ text: 'Task 6', done: 6, total: 11 }), undefined);
  assert.equal(progressProblem({ text: 'Starting', done: 0, total: 11 }), undefined);
  assert.equal(progressProblem({ text: 'Reviewing the diff\n' }), undefined, 'a trailing newline is trimmed away, not refused');
  for (const text of ['', '   ', 'x'.repeat(PROGRESS_TEXT_MAX + 1), 'one\ntwo', 'one\r\ntwo', 'one two', 'tab\u000bbed', 'nul\u0000', '‮flipped']) assert.equal(progressProblem({ text }), PROGRESS_TEXT_MESSAGE, JSON.stringify(text));
  const pairs: { done?: number; total?: number }[] = [{ done: 1 }, { total: 3 }, { done: 4, total: 3 }, { done: 0, total: 0 }, { done: -1, total: 3 }, { done: 1.5, total: 3 }, { done: 1, total: 2.5 }];
  for (const pair of pairs) assert.equal(progressProblem({ text: 'ok', ...pair }), PROGRESS_PAIR_MESSAGE, JSON.stringify(pair));
});

const ITEM_ID = 'gh:I7';
const TASK: Task = { item: { itemId: ITEM_ID, id: '7', title: 'Task 7', body: '', url: 'https://github.com/acme/r/issues/7', source: 'gh' }, stage: 'build', boardColumn: 'Ready', auto: true };
const STAGE_WORKER: Worker = { id: 'w1', runId: 'p1', status: 'working', activityId: activityIdOf(ITEM_ID) };
const LOCAL_WORKER: Worker = { id: 'w2', runId: 'p2', status: 'working', activityId: localActivityId('hive') };
const stageState = (): State => withWork({ ...initialState(1), tasks: [TASK], workers: [STAGE_WORKER] }, ITEM_ID);
const configWith = (off: OptionalTool[]): Config =>
  ({ mcp: { ...MCP_DEFAULTS, off }, comb: { prefix: 'HIVE', sources: [], transitions: [], stages: [], commands: [], hiveSource: true, createIn: 'hive', workspaces: [] } }) as unknown as Config;

// The workers' MCP as mcp-task.test.ts mounts it, with the dispatched events kept
async function harness(t: TestContext, state: State, off: OptionalTool[] = [], ptyId = 'p1'): Promise<{ client: Client; events: HiveEvent[] }> {
  const { facts } = fakeFacts();
  const events: HiveEvent[] = [];
  const unused = async (): Promise<never> => { throw new Error('unused'); };
  const app = express().use(express.json());
  mountMcp(app, {
    machineFor: () => fakeMachine(), live: () => ({ state, config: configWith(off), sources: new Map() }), poll: async () => undefined,
    dispatch: async (event) => { events.push(event); return []; },
    canClose: () => false, relate: unused, canRelate: () => false, facts, memory: { read: unused, update: unused },
    reviews: { read: unused, update: unused }, notifyReview: () => undefined, localReviews: { read: unused, update: unused }, notifyLocalReview: () => undefined, benchmark: { draft: unused }, proposals: { read: unused, save: unused }, hiveVariables: [],
  });
  const http = app.listen(0);
  t.after(() => http.close());
  await once(http, 'listening');
  const client = new Client({ name: 'hive-test', version: '0.0.0' });
  const url = new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/hooks/mcp`);
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { 'x-hive-pty': ptyId } } }));
  t.after(() => client.close());
  return { client, events };
}

async function update(client: Client, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = (await client.callTool({ name: 'hive_update', arguments: args })) as CallToolResult;
  const [first] = result.content;
  return { text: first?.type === 'text' ? first.text : '', isError: result.isError === true };
}

test('hive_update is listed for a stage worker, answers ok and dispatches the trimmed line with its pair and the server\'s time (F5F62API-3)', async (t) => {
  const { client, events } = await harness(t, stageState());
  assert.equal((await client.listTools()).tools.find((tool) => tool.name === 'hive_update')?.description, UPDATE_DESCRIPTION);
  const before = Date.now();
  assert.deepEqual(await update(client, { text: ' Task 6: the reducer rule ', done: 6, total: 11 }), { text: 'ok', isError: false });
  assert.deepEqual(await update(client, { text: 'Reviewing the diff' }), { text: 'ok', isError: false });
  const [paired, alone] = events.map((e) => (e.type === 'update' ? e : undefined));
  const { at, ...rest } = paired?.progress ?? { at: '' };
  assert.deepEqual([paired?.ptyId, rest], ['p1', { text: 'Task 6: the reducer rule', done: 6, total: 11 }]);
  assert.ok(Date.parse(at) >= before && Date.parse(at) <= Date.now(), at);
  assert.deepEqual(Object.keys(alone?.progress ?? {}).sort(), ['at', 'text'], 'no pair: no done, no total');
});

test('a bad line is refused with the rule it breaks and dispatches nothing; an unknown worker gets unknown_worker (F5F62API-3)', async (t) => {
  const { client, events } = await harness(t, stageState());
  assert.deepEqual(await update(client, { text: 'a\nb' }), { text: PROGRESS_TEXT_MESSAGE, isError: true });
  assert.deepEqual(await update(client, { text: 'x', done: 3 }), { text: PROGRESS_PAIR_MESSAGE, isError: true });
  assert.deepEqual(events, []);
  const ghost = await harness(t, stageState(), [], 'ghost');
  assert.deepEqual(await update(ghost.client, { text: 'x' }), { text: 'unknown worker', isError: true });
});

test('a local session is not offered hive_update, and mcp.off with hive_update leaves it out of a stage worker\'s tools/list (F5F62API-3, decision 9)', async (t) => {
  const local = await harness(t, withLocal({ ...stageState(), workers: [STAGE_WORKER, LOCAL_WORKER] }, 'hive'), [], 'p2');
  assert.equal((await local.client.listTools()).tools.some((tool) => tool.name === 'hive_update'), false);
  const off = await harness(t, stageState(), ['hive_update']);
  assert.equal((await off.client.listTools()).tools.some((tool) => tool.name === 'hive_update'), false);
  const answer = await update(off.client, { text: 'x' });
  assert.equal(answer.isError, true);
  assert.match(answer.text, /Tool hive_update not found/);
});
