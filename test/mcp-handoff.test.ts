import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { resultOf } from '../src/activities.js';
import { mountMcp, type McpDeps, UNKNOWN_WORKER_MESSAGE } from '../src/mcp.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { withHandoff } from '../src/spawn.js';
import type { Config, HiveEvent, State, Task, Worker } from '../src/types.js';
import { activityIdOf, withWork } from './fixtures/work.js';
import { combConfig, fakeFacts } from './fakes.js';
import type { RecordInput } from '../src/facts.js';

// #1262: hive_handoff on a small app over the real reducer, so a write is read back from the state it made

const TASK: Task = { item: { itemId: 'board:1', id: '1', title: 'Task 1', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const worker: Worker = { id: 'w1', runId: 'r1', status: 'working', activityId: activityIdOf('board:1') };
const HANDOFF = { changed: [], decisions: [], open: [], verified: 'read only' };

interface Served { client: Client; state(): State; events: HiveEvent[]; records: RecordInput[]; copied: string[] }

async function serve(t: TestContext, ptyId = 'r1', result: Record<string, unknown> = { spec: 'docs/s.md' }): Promise<Served> {
  let state: State = { ...withWork({ ...initialState(1), tasks: [TASK] }, 'board:1', {}, { result }), workers: [worker] };
  const events: HiveEvent[] = [];
  const copied: string[] = [];
  const { facts, records } = fakeFacts();
  const config = { comb: combConfig(), mcp: { off: [], servers: [] } } as unknown as Config;
  const deps = {
    live: () => ({ state, config, sources: new Map() }), facts,
    copyDocument: (id: string, kind: string) => { copied.push(`${id} ${kind}`); },
    dispatch: async (event: HiveEvent) => { events.push(event); state = reduce(state, event).state; return []; },
  } as unknown as McpDeps;
  const app = express();
  app.use(express.json());
  mountMcp(app, deps);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const client = new Client({ name: 'hive-test', version: '0.0.0' });
  const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks/mcp`);
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { 'x-hive-pty': ptyId } } }));
  t.after(() => client.close());
  return { client, state: () => state, events, records, copied };
}

async function call(client: Client, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = (await client.callTool({ name: 'hive_handoff', arguments: args })) as CallToolResult;
  const [first] = result.content;
  return { text: first?.type === 'text' ? first.text : '', isError: result.isError === true };
}

test('hive_handoff reads nothing yet, saves the rendered document under its kind, replaces it whole and reads it back (#1262)', async (t) => {
  const { client, state, records } = await serve(t);
  assert.deepEqual(await call(client, { kind: 'design' }), { text: 'no design yet', isError: false });
  assert.deepEqual(await call(client, { kind: 'design', ...HANDOFF, sections: [{ heading: 'Screens', text: 'one' }] }), { text: 'saved as result.design', isError: false });
  assert.deepEqual(await call(client, { kind: 'design', ...HANDOFF }), { text: 'saved as result.design', isError: false });
  const result = resultOf(state(), 'board:1')!;
  assert.match(String(result.design), /^## Design handoff: Task 1 \(#1\)\n/);
  assert.doesNotMatch(String(result.design), /Screens/, 'the whole document, never a part of it');
  assert.equal(result.spec, 'docs/s.md');
  assert.deepEqual(await call(client, { kind: 'design' }), { text: String(result.design), isError: false });
  const named = records.filter((r) => r.event === 'mcp.call');
  assert.equal(JSON.stringify(named).includes('read only'), false, 'a record never holds the text');
  assert.ok(named.every((r) => 'tool' in r && r.tool === 'hive_handoff'));
});

test('a refused write names why and changes nothing: missing fields, the other family\'s, a result over the cap (#1262)', async (t) => {
  const { client, state, events, records } = await serve(t);
  const before = state();
  assert.deepEqual(await call(client, { kind: 'brief', goal: 'x' }), { text: 'brief is missing: in, out, decisions, open, references', isError: true });
  assert.deepEqual(await call(client, { kind: 'design', ...HANDOFF, goal: 'x' }), { text: 'design does not take: goal', isError: true });
  const big = await call(client, { kind: 'design', ...HANDOFF, verified: 'x'.repeat(64 * 1024) });
  assert.deepEqual(big, { text: "result, merged with the task's, is over 64 KB serialized", isError: true });
  assert.deepEqual([events, state()], [[], before]);
  assert.deepEqual(records.flatMap((r) => ('reason' in r ? [r.reason] : [])), ['bad_document', 'bad_document', 'bad_result']);
});

test('an unknown worker is refused; a handoff written by the tool leads the next stage\'s new session (#692, #1262)', async (t) => {
  const ghost = await serve(t, 'ghost');
  assert.deepEqual(await call(ghost.client, { kind: 'design' }), { text: UNKNOWN_WORKER_MESSAGE, isError: true });
  const { client, state } = await serve(t);
  await call(client, { kind: 'handoff', ...HANDOFF });
  assert.match(withHandoff('/hive:build', { handoff: true }, resultOf(state(), 'board:1'), 'new'), /^\/hive:build\n\nHandoff from the previous stage:\n\n## Handoff: Task 1 \(#1\)/);
});

test('a saved document asks for its copy; a read, a refusal and the session handoff do not (#1262)', async (t) => {
  const { client, copied, events } = await serve(t);
  await call(client, { kind: 'design' });
  await call(client, { kind: 'design', open: [] });
  await call(client, { kind: 'handoff', ...HANDOFF });
  assert.deepEqual(copied, []);
  await call(client, { kind: 'design', ...HANDOFF });
  assert.deepEqual(copied, ['board:1 design']);
  assert.ok(events.every((e) => e.type === 'document' && new Date(e.at).toISOString() === e.at), 'each write says when, in ISO (#1315)');
});
