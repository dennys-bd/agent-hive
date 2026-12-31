import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { parseConfig } from '../src/config.js';
import { initialState } from '../src/orchestrator.js';
import { parseItems } from '../src/proposal-items.js';
import { createProposalStore, proposalPath, type ProposalStore } from '../src/proposal-store.js';
import { stampProposal } from '../src/proposal.js';
import { registerProposalRoutes } from '../src/server-proposal.js';
import type { Config, ProposalAsked, ShownProposal, WorkspaceProposal } from '../src/types.js';
import { combConfig, fakeLog, workspacesAt } from './fakes.js';
import { fakeMachine } from './fake-machine.js';
import { tempDir } from './temp-dir.js';

// A proposal's routes (#1408): the summary, one workspace's proposal, apply and discard
const BY = { id: 'p1', at: '2026-12-31T10:00:00.000Z', session: { runId: 'r1', activityId: 'local:app', agent: 'claude' } } as const;
const ASKED: ProposalAsked = { at: '2026-12-31T09:00:00.000Z', session: { runId: 'r2', activityId: 'local:site', agent: 'claude' } };
const SETUP = { kind: 'setup', value: 'RUN new' };
const TEARDOWN = { kind: 'teardown', value: 'RUN down' };
const BAD_TIMEOUT = { kind: 'setupTimeout', value: 'soon' };

function configWith(): Config {
  const [base] = workspacesAt('/repo/app');
  const workspaces = ['app', 'site', 'docs'].map((name) => ({ ...base, name, path: `/repo/${name}` }));
  return parseConfig(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }] }));
}
// i1, i2… in the order sent
function propose(config: Config, workspace: string, sent: object[], id: string = BY.id): WorkspaceProposal {
  const items = parseItems(sent.map((item) => ({ reason: { text: 'why', source: 'session' }, ...item })));
  if (!Array.isArray(items)) return assert.fail(items.message);
  return stampProposal(config, workspace, items, { ...BY, id }).proposal ?? assert.fail('no proposal');
}

type Answer = [status: number, body: Record<string, unknown>];
interface Rig { home: string; config: Config; store: ProposalStore; lines: string[]; get(path: string): Promise<Answer> }

// The routes alone over a real store; every folder is its own git top level
async function serve(t: TestContext): Promise<Rig> {
  const config = configWith();
  const home = await tempDir(t, 'home-');
  const { log, lines } = fakeLog();
  const store = createProposalStore({ home, log, isLive: () => true, notify: () => undefined });
  const machine = fakeMachine({ fs: { realpath: async (path: string) => path }, exec: async () => ({ stdout: '' }) });
  const app = express().use(express.json());
  registerProposalRoutes(app, {
    requireLive: () => ({ state: initialState(0), runtime: { config } }), proposals: store, machineFor: () => machine, isStopped: async () => false, hive: [], log,
  });
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => { http.close(); });
  const get: Rig['get'] = async (path) => {
    const res = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/workspaces/${path}`);
    return [res.status, (await res.json()) as Record<string, unknown>];
  };
  return { home, config, store, lines, get };
}

test('the summary counts what is left and applied, keeps asked, and lists a quiet workspace (#1408)', async (t) => {
  const { config, store, get } = await serve(t);
  await store.save('app', propose(config, 'app', [SETUP, TEARDOWN, BAD_TIMEOUT]));
  await store.markApplied('app', 'p1', ['i1']);
  await store.ask('site', ASKED);
  assert.deepEqual(await get('proposals'), [200, { workspaces: [{ workspace: 'app', proposal: { ...BY, left: 2, applied: 1 } }, { workspace: 'site', asked: ASKED }, { workspace: 'docs' }] }]);
});

test('a file that is not JSON reads as quiet in the summary, fails its own read, and logs the error\'s class alone (#1408)', async (t) => {
  const { home, config, store, lines, get } = await serve(t);
  await store.save('app', propose(config, 'app', [SETUP]));
  await writeFile(proposalPath(home, 'site'), 'not json');
  assert.deepEqual(await get('proposals'), [200, { workspaces: [{ workspace: 'app', proposal: { ...BY, left: 1, applied: 0 } }, { workspace: 'site' }, { workspace: 'docs' }] }]);
  const [status, body] = await get('site/proposal');
  assert.deepEqual([status, body.code, typeof body.error], [500, 'proposal_failed', 'string']);
  assert.deepEqual(lines, ['ERROR proposal site: summary not read (SyntaxError)', 'ERROR proposal site: read failed (SyntaxError)']);
});

test('a workspace\'s proposal is read as shown gives it; a quiet one has none and an unknown one is a 404 (#1408)', async (t) => {
  const { config, store, get } = await serve(t);
  const proposal = propose(config, 'app', [SETUP, BAD_TIMEOUT]);
  await store.save('app', proposal);
  const [status, body] = await get('app/proposal');
  const read = body.proposal as ShownProposal;
  assert.deepEqual([status, read.id, read.items[0]], [200, 'p1', { ...proposal.items[0], isOutOfDate: false, affects: [] }]);
  assert.match(read.items[1]?.refusal ?? 'valid', /must be a timeout/);
  assert.deepEqual(await get('site/proposal'), [200, {}]);
  assert.deepEqual(await get('ghost/proposal'), [404, { error: 'unknown workspace', code: 'unknown_workspace' }]);
});
