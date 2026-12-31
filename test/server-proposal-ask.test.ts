import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { localActivityId } from '../src/activities.js';
import { parseConfig } from '../src/config.js';
import type { Machine } from '../src/machine.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { createProposalStore, proposalPath, type ProposalStore } from '../src/proposal-store.js';
import { createServer } from '../src/server.js';
import { type ProposalAskDeps, registerProposalAskRoute } from '../src/server-proposal-ask.js';
import { spawnedRun } from '../src/tasks.js';
import type { AgentId, HiveEvent, OptionalTool, ProposalAsked, ProposalFile, State } from '../src/types.js';
import { combConfig, fakeLog, fakeSpawn, tempHive, withToplevel, WORKSPACE, workspacesAt } from './fakes.js';
import { fakeMachine } from './fake-machine.js';
import { withLocal } from './fixtures/work.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// "Ask the agent" on a workspace (#1407): a local session on /hive:setup, kept as the workspace's `asked`
const EARLIER: ProposalAsked = { at: '2026-12-30T10:00:00.000Z', session: { runId: 'r0', activityId: 'local:app', agent: 'claude' } };
const WITH_SHELL = fakeMachine({ info: { shell: '/bin/sh' } });
const NO_SHELL = fakeMachine({ info: { shell: undefined } });

interface Options { off?: OptionalTool[]; agent?: AgentId; startError?: string; machine?: Machine; ask?: ProposalStore['ask'] }
interface Rig { events: HiveEvent[]; lines: string[]; store: ProposalStore; state(): State; post(name: string): Promise<[number, Record<string, unknown>]> }

// The route over the real reducer and store; a start that fails reaches the state as the server's does
async function serve(t: TestContext, { off = [], agent = 'claude', startError, machine = WITH_SHELL, ask }: Options = {}): Promise<Rig> {
  const config = parseConfig(combConfig({ workspaces: [{ ...workspacesAt('/repo/app')[0], name: 'app' }], stages: [{ name: 'dev', from: {} }], mcp: { off, servers: [] } }));
  const { log, lines } = fakeLog();
  const store = createProposalStore({ home: await tempDir(t, 'home-'), log, isLive: (name) => name === 'app', notify: () => undefined });
  await store.ask('app', EARLIER);
  let state = withLocal({ ...initialState(0), workspaces: ['app'], defaultAgent: agent }, 'app');
  const events: HiveEvent[] = [];
  const dispatch: ProposalAskDeps['dispatch'] = async (event) => {
    events.push(event);
    const { state: next, effects } = reduce(state, event);
    const run = spawnedRun(effects);
    state = run === undefined || startError === undefined ? next : reduce(next, { type: 'spawnFailed', ptyId: run.ptyId, message: startError }).state;
    return effects;
  };
  const app = express().use(express.json());
  registerProposalAskRoute(app, {
    dispatch, log, machineFor: () => machine, language: () => 'en', latest: () => state, requireLive: () => ({ runtime: { config } }),
    started: async () => { if (startError !== undefined) throw new Error(startError); }, proposals: { ask: ask ?? store.ask },
  });
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => { http.close(); });
  const post: Rig['post'] = async (name) => {
    const res = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/workspaces/${name}/proposal/ask`, { method: 'POST' });
    return [res.status, (await res.json()) as Record<string, unknown>];
  };
  return { events, lines, store, state: () => state, post };
}

test('the route opens a local session on /hive:setup, names no agent, and keeps it as asked over the earlier one (#1407)', async (t) => {
  const { events, store, state, post } = await serve(t);
  const [status, body] = await post('app');
  const [worker] = state().workers.filter((w) => w.status !== 'empty');
  assert.deepEqual([status, body], [200, { ok: true, ptyId: worker.runId }]);
  assert.deepEqual(events, [{ type: 'newLocalSession', activityId: localActivityId('app'), prompt: '/hive:setup' }]);
  assert.deepEqual((await store.read('app')).asked, { at: worker.startedAt, session: { runId: worker.runId, activityId: localActivityId('app'), agent: 'claude', sessionId: worker.sessionId } });
});

test('the session runs on the default agent; one that names its session later is kept by its run alone (#1407)', async (t) => {
  const { store, state, post } = await serve(t, { agent: 'codex' });
  await post('app');
  const [worker] = state().workers.filter((w) => w.status !== 'empty');
  assert.deepEqual((await store.read('app')).asked?.session, { runId: worker.runId, activityId: localActivityId('app'), agent: 'codex' });
});

test('an unknown workspace, either tool turned off and a machine that cannot run it are refused with a code; nothing opens or is stored (#1407)', async (t) => {
  const cases: [Options, string, number, string][] = [
    [{}, 'ghost', 404, 'unknown_workspace'], [{ off: ['hive_settings'] }, 'app', 409, 'mcp_off'], [{ off: ['hive_propose'] }, 'app', 409, 'mcp_off'], [{ machine: NO_SHELL }, 'app', 409, 'machine_needs'],
  ];
  for (const [options, name, status, code] of cases) {
    const { events, store, post } = await serve(t, options);
    const [got, body] = await post(name);
    assert.deepEqual([got, body.code, typeof body.error], [status, code, 'string']);
    assert.deepEqual(events, []);
    assert.deepEqual(await store.read('app'), { asked: EARLIER });
  }
});

test('a session that does not open keeps the earlier ask and answers no pty (#1407)', async (t) => {
  const { store, state, post } = await serve(t, { startError: 'no pty' });
  assert.deepEqual(await post('app'), [200, { ok: true }]);
  assert.equal(state().error, 'no pty');
  assert.deepEqual(await store.read('app'), { asked: EARLIER });
});

test('an ask that cannot be stored still answers the session, and the log holds the error\'s class only (#1407)', async (t) => {
  const { lines, post } = await serve(t, { ask: async () => { throw new TypeError('hidden/path'); } });
  const [status, body] = await post('app');
  assert.deepEqual([status, typeof body.ptyId], [200, 'string']);
  assert.deepEqual(lines, ['ERROR proposal app: the asked session was not stored (TypeError)']);
});

test('through the server: the session\'s first message is /hive:setup and the workspace\'s file names its run (#1407)', { timeout: 60_000 }, async (t) => {
  const { home, repo } = await tempHive(t);
  const config = parseConfig(combConfig({ workspaces: workspacesAt(repo), stages: [{ name: 'dev', from: {} }] }));
  const { spawn, workers } = fakeSpawn();
  const server = createServer({
    secret: SECRET, home, launchPty: spawn, exec: withToplevel(async () => ({ stdout: '' })), runtime: { config, sources: new Map() }, state: { ...initialState(0), workspaces: [WORKSPACE] },
  });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  const res = await hiveFetch(`${base}/workspaces/${WORKSPACE}/proposal/ask`, { method: 'POST', headers: { 'x-hive-ui': '1' } });
  const { ptyId } = (await res.json()) as { ptyId?: string };
  assert.deepEqual([res.status, workers.map((w) => w.launch.ptyId)], [200, [ptyId]]);
  assert.equal(await readFile(workers[0].launch.promptPath ?? assert.fail('no prompt'), 'utf8'), '/hive:setup');
  const stored = JSON.parse(await readFile(proposalPath(home, WORKSPACE), 'utf8')) as ProposalFile;
  assert.equal(stored.asked?.session.runId, ptyId);
});
