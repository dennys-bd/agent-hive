import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { parseConfig } from '../src/config.js';
import { initialState } from '../src/orchestrator.js';
import { COPY_KIND_MESSAGE, ON_MESSAGE, registerDocumentRoutes } from '../src/server-documents.js';
import { UNKNOWN_TASK_MESSAGE } from '../src/server-tasks.js';
import { SAVE_MESSAGE, WORKSPACE_MESSAGE } from '../src/server-variables.js';
import type { Config, HiveEvent, State, Task } from '../src/types.js';
import { combConfig, fakeLog, GITHUB_ENTRY } from './fakes.js';

// #1262: the copy's switch, one workspace at a time, and a failed copy's two answers

const task = { item: { itemId: 'board:1', id: '1', title: 'T', body: '', url: 'u', source: 'board' }, stage: 'dev', auto: true } as Task;

async function serve(t: TestContext, failSave = false) {
  let config: Config = parseConfig(combConfig({ sources: [GITHUB_ENTRY] }));
  const state: State = { ...initialState(1), tasks: [task] };
  const copied: string[] = [];
  const events: HiveEvent[] = [];
  const app = express();
  app.use(express.json());
  registerDocumentRoutes(app, {
    requireLive: () => ({ state, runtime: { config } }), queueSave: (save) => save(), log: fakeLog().log,
    saveConfig: async (next) => { if (failSave) throw new Error('disk full'); config = next; },
    copy: async (id, kind) => { copied.push(`${id} ${kind}`); }, dispatch: async (event) => { events.push(event); },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown): Promise<[number, unknown]> => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return [res.status, await res.json()];
  };
  return { call, config: () => config, copied, events };
}

test('PUT copy-documents turns one workspace on and off; an unknown one, a body without a boolean and a failed save are refused (#1262)', async (t) => {
  const r = await serve(t);
  assert.deepEqual(await r.call('PUT', '/workspaces/hive/copy-documents', { on: true }), [200, { on: true }]);
  assert.equal(r.config().comb.workspaces[0].copyDocuments, true);
  assert.deepEqual(await r.call('PUT', '/workspaces/hive/copy-documents', { on: false }), [200, { on: false }]);
  assert.deepEqual(await r.call('PUT', '/workspaces/nobody/copy-documents', { on: true }), [400, { error: WORKSPACE_MESSAGE }]);
  for (const body of [{}, { on: 'true' }]) assert.deepEqual(await r.call('PUT', '/workspaces/hive/copy-documents', body), [400, { error: ON_MESSAGE }]);
  assert.deepEqual(await (await serve(t, true)).call('PUT', '/workspaces/hive/copy-documents', { on: true }), [500, { error: SAVE_MESSAGE }]);
});

test('POST tries a copy again and DELETE closes its failure; an unknown task or kind, the session handoff included, is a 400 (#1262)', async (t) => {
  const r = await serve(t);
  assert.deepEqual(await r.call('POST', '/tasks/board%3A1/documents/design/copy'), [200, { ok: true }]);
  assert.deepEqual(await r.call('DELETE', '/tasks/board%3A1/documents/design/copy'), [200, { ok: true }]);
  assert.deepEqual([r.copied, r.events], [['board:1 design'], [{ type: 'documentCopyDismissed', taskId: 'board:1', kind: 'design' }]]);
  for (const method of ['POST', 'DELETE']) {
    for (const kind of ['handoff', 'x']) assert.deepEqual(await r.call(method, `/tasks/board%3A1/documents/${kind}/copy`), [400, { error: COPY_KIND_MESSAGE }]);
    assert.deepEqual(await r.call(method, '/tasks/nope/documents/design/copy'), [400, { error: `id: ${UNKNOWN_TASK_MESSAGE}` }]);
  }
  assert.equal(r.copied.length + r.events.length, 2);
});
