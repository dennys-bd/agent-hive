import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import express from 'express';
import { localActivityId } from '../src/activities.js';
import { CONFIG_FILE, parseConfig, workspaceByName } from '../src/config.js';
import { writeConfigFile } from '../src/config-write.js';
import { initialState } from '../src/orchestrator.js';
import { parseItems } from '../src/proposal-items.js';
import { createProposalStore, proposalPath, type ProposalStore } from '../src/proposal-store.js';
import { stampProposal } from '../src/proposal.js';
import { createServer } from '../src/server.js';
import { registerProposalRoutes } from '../src/server-proposal.js';
import { SAVE_MESSAGE } from '../src/server-variables.js';
import type { Config, OpenResult, ProposalAsked, ShownProposal, WorkspaceProposal } from '../src/types.js';
import { combConfig, fakeLog, fakeSpawn, tempHive, withToplevel, WORKSPACE, workspacesAt } from './fakes.js';
import { fakeMachine } from './fake-machine.js';
import { hiveFetch, SECRET } from './secret-client.js';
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
// onCheck: runs at each git call, as something that happens while the checks run. activation: fails before or after the live config changes
interface Options { onCheck?(store: ProposalStore): Promise<unknown>; failWrite?: boolean; activation?: 'before' | 'after'; markApplied?: ProposalStore['markApplied']; beforeDiscard?(store: ProposalStore): Promise<unknown> }
interface Rig {
  home: string; config: Config; store: ProposalStore; lines: string[]; written: Config[]; notified: string[]; current(): Config;
  get(path: string): Promise<Answer>; post(path: string, body: unknown): Promise<Answer>;
}

// The routes alone over a real store; every folder is its own git top level
async function serve(t: TestContext, { onCheck, failWrite = false, activation, markApplied, beforeDiscard }: Options = {}): Promise<Rig> {
  const config = configWith();
  let current = config;
  const [written, notified]: [Config[], string[]] = [[], []];
  const home = await tempDir(t, 'home-');
  const { log, lines } = fakeLog();
  const store = createProposalStore({ home, log, isLive: () => true, notify: (workspace) => void notified.push(workspace) });
  const machine = fakeMachine({ fs: { realpath: async (path: string) => path }, exec: async () => { await onCheck?.(store); return { stdout: '' }; } });
  const app = express().use(express.json());
  registerProposalRoutes(app, {
    requireLive: () => ({ state: initialState(0), runtime: { config: current } }), machineFor: () => machine, isStopped: async () => false, hive: [], log,
    proposals: { ...store, ...(markApplied === undefined ? {} : { markApplied }), discard: async (workspace, id) => { await beforeDiscard?.(store); return store.discard(workspace, id); } },
    queueSave: (save) => save(),
    writeConfig: async (next) => {
      if (failWrite) throw new TypeError('hidden/path');
      written.push(next);
    },
    activate: async (next) => {
      if (activation === 'before') throw new TypeError('hidden/path');
      current = next;
      if (activation === 'after') throw new TypeError('hidden/path');
    },
  });
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => { http.close(); });
  const call = async (path: string, init?: RequestInit): Promise<Answer> => {
    const res = await fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/workspaces/${path}`, init);
    return [res.status, (await res.json()) as Record<string, unknown>];
  };
  const post: Rig['post'] = (path, body) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { home, config, store, lines, written, notified, current: () => current, get: (path) => call(path), post };
}

test('the summary counts what is left and applied, keeps asked, and lists a quiet workspace (#1408)', async (t) => {
  const { config, store, get } = await serve(t);
  await store.save('app', propose(config, 'app', [SETUP, TEARDOWN, BAD_TIMEOUT]));
  await store.markApplied('app', 'p1', ['i1']);
  await store.ask('site', ASKED);
  assert.deepEqual(await get('proposals'), [200, { workspaces: [{ workspace: 'app', proposal: { ...BY, left: 2, applied: 1, kinds: ['teardown', 'setupTimeout'] } }, { workspace: 'site', asked: ASKED }, { workspace: 'docs' }] }]);
});

test('the summary names each kind left once, in the proposal\'s order, and no kind that only an applied item has (#1410)', async (t) => {
  const { config, store, get } = await serve(t);
  const nested = (value: string): object => ({ kind: 'nestedRepo', value });
  await store.save('app', propose(config, 'app', [SETUP, nested('docs'), TEARDOWN, nested('site')]));
  await store.markApplied('app', 'p1', ['i1']);
  const [, body] = await get('proposals');
  const [app] = body.workspaces as { proposal?: { kinds: string[] } }[];
  assert.deepEqual(app?.proposal?.kinds, ['nestedRepo', 'teardown']);
});

test('a file that is not JSON reads as quiet in the summary, fails its own read, and logs the error\'s class alone (#1408)', async (t) => {
  const { home, config, store, lines, get } = await serve(t);
  await store.save('app', propose(config, 'app', [SETUP]));
  await writeFile(proposalPath(home, 'site'), 'not json');
  assert.deepEqual(await get('proposals'), [200, { workspaces: [{ workspace: 'app', proposal: { ...BY, left: 1, applied: 0, kinds: ['setup'] } }, { workspace: 'site' }, { workspace: 'docs' }] }]);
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

const marks = async (store: ProposalStore): Promise<(boolean | undefined)[]> => ((await store.read('app')).proposal?.items ?? []).map((item) => item.applied);

test('an apply writes once, marks the ticked items and leaves the rest pending (#1408)', async (t) => {
  const { config, store, written, current, post } = await serve(t);
  await store.save('app', propose(config, 'app', [SETUP, TEARDOWN, { kind: 'baseBranch', value: 'dev' }]));
  assert.deepEqual(await post('app/proposal/apply', { id: 'p1', items: ['i1', 'i3'] }), [200, { ok: true }]);
  assert.equal(written.length, 1);
  assert.equal(written[0], current(), 'the config written is the one activated');
  const app = workspaceByName(current(), 'app');
  assert.deepEqual([app?.setup, app?.teardown, app?.baseBranch], ['RUN new', undefined, 'dev']);
  assert.deepEqual(await marks(store), [true, false, true]);
});

test('the last item applied, and a discard, leave the workspace quiet, with one event each (#1408)', async (t) => {
  for (const [path, body] of [['app/proposal/apply', { id: 'p1', items: ['i1'] }], ['app/proposal/discard', { id: 'p1' }]] as const) {
    const { config, store, notified, get, post } = await serve(t);
    await store.save('app', propose(config, 'app', [SETUP]));
    await store.ask('app', ASKED);
    notified.length = 0;
    assert.deepEqual(await post(path, body), [200, { ok: true }]);
    assert.deepEqual(notified, ['app']);
    assert.deepEqual(await get('proposals'), [200, { workspaces: [{ workspace: 'app' }, { workspace: 'site' }, { workspace: 'docs' }] }]);
  }
});

test('an id that is not the pending proposal\'s is refused by both, and nothing changes (#1408)', async (t) => {
  const { config, store, written, post } = await serve(t);
  await store.save('app', propose(config, 'app', [SETUP]));
  const before = await store.read('app');
  const calls = [['app/proposal/apply', { id: 'p0', items: ['i1'] }], ['app/proposal/discard', { id: 'p0' }], ['site/proposal/apply', { id: 'p1', items: ['i1'] }], ['site/proposal/discard', { id: 'p1' }]] as const;
  for (const [path, body] of calls) {
    const [status, answer] = await post(path, body);
    assert.deepEqual([status, answer.code], [409, 'stale_proposal'], path);
  }
  assert.deepEqual([written, await store.read('app')], [[], before]);
});

test('a proposal saved while the checks run makes the apply stale: nothing is written and the new one stays (#1408)', async (t) => {
  const next = propose(configWith(), 'app', [TEARDOWN], 'p2');
  const { config, store, written, post } = await serve(t, { onCheck: (held) => held.save('app', next) });
  await store.save('app', propose(config, 'app', [SETUP]));
  const [status, answer] = await post('app/proposal/apply', { id: 'p1', items: ['i1'] });
  assert.deepEqual([status, answer.code], [409, 'stale_proposal']);
  assert.deepEqual([written, await store.read('app')], [[], { proposal: next }]);
});

test('a proposal saved between a discard\'s check and its write is kept, and the discard is stale (#1408)', async (t) => {
  const next = propose(configWith(), 'app', [TEARDOWN], 'p2');
  const { config, store, post } = await serve(t, { beforeDiscard: (held) => held.save('app', next) });
  await store.save('app', propose(config, 'app', [SETUP]));
  const [status, answer] = await post('app/proposal/discard', { id: 'p1' });
  assert.deepEqual([status, answer.code, await store.read('app')], [409, 'stale_proposal', { proposal: next }]);
});

test('a file that cannot be written is no refusal: no item is named and none is marked (#1408)', async (t) => {
  const { config, store, lines, current, post } = await serve(t, { failWrite: true });
  await store.save('app', propose(config, 'app', [SETUP]));
  assert.deepEqual(await post('app/proposal/apply', { id: 'p1', items: ['i1'] }), [500, { error: SAVE_MESSAGE, code: 'not_written' }]);
  assert.deepEqual([current(), await marks(store)], [config, [false]]);
  assert.deepEqual(lines, ['ERROR proposal app: apply: hive.config.json not written (TypeError)']);
});

test('an activation that fails answers so, and marks the items only when the new config is the live one (#1408)', async (t) => {
  for (const [activation, expected] of [['before', [false, false]], ['after', [true, false]]] as const) {
    const { config, store, lines, post } = await serve(t, { activation });
    await store.save('app', propose(config, 'app', [SETUP, TEARDOWN]));
    const [status, answer] = await post('app/proposal/apply', { id: 'p1', items: ['i1'] });
    assert.deepEqual([status, answer.code, answer.item, await marks(store)], [500, 'not_activated', undefined, expected], activation);
    assert.deepEqual(lines, ['ERROR proposal app: apply: settings saved, not activated (TypeError)']);
  }
});

test('items that cannot be marked still answer success: the settings are saved (#1408)', async (t) => {
  const { config, store, lines, written, post } = await serve(t, { markApplied: async () => { throw new TypeError('hidden/path'); } });
  await store.save('app', propose(config, 'app', [SETUP]));
  assert.deepEqual(await post('app/proposal/apply', { id: 'p1', items: ['i1'] }), [200, { ok: true }]);
  assert.deepEqual([written.length, lines], [1, ['ERROR proposal app: apply: items not marked (TypeError)']]);
});

test('a body of another shape is a 400 and an unknown workspace a 404 (#1408)', async (t) => {
  const { post } = await serve(t);
  const ids = Array.from({ length: 51 }, (_, i) => `i${i}`);
  for (const body of [{}, { id: 'p1' }, { id: 'p1', items: [] }, { id: 'p1', items: [''] }, { id: 'p1', items: ids }, { id: 'p1', items: ['i1'], force: true }]) {
    assert.equal((await post('app/proposal/apply', body))[0], 400, JSON.stringify(body));
  }
  for (const body of [{}, { id: '' }, { id: 'p1', items: ['i1'] }]) assert.equal((await post('app/proposal/discard', body))[0], 400, JSON.stringify(body));
  for (const [path, body] of [['ghost/proposal/apply', { id: 'p1', items: ['i1'] }], ['ghost/proposal/discard', { id: 'p1' }]] as const) {
    assert.deepEqual(await post(path, body), [404, { error: 'unknown workspace', code: 'unknown_workspace' }]);
  }
});

// The whole server on a real home, one proposal of `sent` saved for its workspace
interface Hive { home: string; base: string; file(): Promise<string>; saved(): Promise<Config>; post(path: string, body: unknown): Promise<Answer>; summary(): Promise<unknown> }
async function boot(t: TestContext, ...sent: object[]): Promise<Hive> {
  const { home, repo } = await tempHive(t);
  const config = parseConfig(combConfig({ workspaces: workspacesAt(repo), stages: [{ name: 'dev', from: {} }] }));
  await writeConfigFile(home, config);
  const seed = createProposalStore({ home, isLive: () => true, notify: () => undefined, log: { warn: () => undefined } });
  await seed.save(WORKSPACE, propose(config, WORKSPACE, sent));
  const server = createServer({
    secret: SECRET, home, launchPty: fakeSpawn().spawn, exec: withToplevel(async () => ({ stdout: '' })), runtime: { config, sources: new Map() }, state: { ...initialState(0), workspaces: [WORKSPACE] },
  });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  await server.boot(initialState(0)); // as hive.ts does: the semaphores come with it (#1429)
  const file = (): Promise<string> => readFile(join(home, CONFIG_FILE), 'utf8');
  return {
    home, base, file, saved: async () => JSON.parse(await file()) as Config,
    post: async (path, body) => {
      const res = await hiveFetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body) });
      return [res.status, (await res.json()) as Record<string, unknown>];
    },
    summary: async () => (await hiveFetch(`${base}/workspaces/proposals`)).json(),
  };
}
const APPLY = `/workspaces/${WORKSPACE}/proposal/apply`;
const TEST_COMMAND = { kind: 'variable', name: 'testCommand', value: 'pnpm run-every-check' };

test('through the server: a setup and a variable are saved and the workspace\'s plugin folder renders again (#1408)', { timeout: 60_000 }, async (t) => {
  const hive = await boot(t, SETUP, TEST_COMMAND, TEARDOWN);
  const skill = join(hive.home, 'plugins', WORKSPACE, 'skills', 'plan', 'SKILL.md');
  assert.doesNotMatch(await readFile(skill, 'utf8'), /pnpm run-every-check/);
  assert.deepEqual(await hive.post(APPLY, { id: 'p1', items: ['i1', 'i2'] }), [200, { ok: true }]);
  const [workspace] = (await hive.saved()).comb.workspaces;
  assert.deepEqual([workspace?.setup, workspace?.variables, workspace?.teardown], ['RUN new', { testCommand: 'pnpm run-every-check' }, undefined]);
  assert.match(await readFile(skill, 'utf8'), /pnpm run-every-check/);
  assert.deepEqual(await hive.summary(), { workspaces: [{ workspace: WORKSPACE, proposal: { ...BY, left: 1, applied: 2, kinds: ['teardown'] } }] });
});

test('through the server: a new command with a new semaphore has its shim, and the semaphore holds a second line (#1408)', { timeout: 60_000 }, async (t) => {
  const hive = await boot(t, { kind: 'command', name: 'types', create: {}, value: { command: 'pnpm tsc', semaphore: { name: 'memory', limit: 1, reservation: '1m' } } });
  assert.deepEqual(await hive.post(APPLY, { id: 'p1', items: ['i1'] }), [200, { ok: true }]);
  assert.equal(existsSync(join(hive.home, 'command-shims', 'pnpm')), true);
  const acquire = async (): Promise<string> => {
    const [, { ptyId = '' }] = (await hive.post(`/activities/${encodeURIComponent(localActivityId(WORKSPACE))}/shell`, {})) as unknown as [number, OpenResult];
    const form = new URLSearchParams([['arg', 'pnpm'], ['arg', 'tsc'], ['pid', String(process.pid)]]);
    return (await hiveFetch(`${hive.base}/hooks/semaphores/acquire`, { method: 'POST', headers: { 'x-hive-pty': ptyId }, body: form })).text();
  };
  assert.deepEqual([await acquire(), await acquire()], ['run memory\n', 'wait memory 1\n']);
});

test('through the server: a refused item leaves the file byte for byte, and the same request without it succeeds (#1408)', { timeout: 60_000 }, async (t) => {
  const hive = await boot(t, SETUP, BAD_TIMEOUT);
  const before = [await hive.file(), await readFile(proposalPath(hive.home, WORKSPACE), 'utf8')];
  const [status, answer] = await hive.post(APPLY, { id: 'p1', items: ['i1', 'i2'] });
  assert.deepEqual([status, answer.code, answer.item], [400, 'item_refused', 'i2']);
  assert.match(String(answer.error), /must be a timeout/);
  assert.deepEqual([await hive.file(), await readFile(proposalPath(hive.home, WORKSPACE), 'utf8')], before);
  assert.deepEqual(await hive.post(APPLY, { id: 'p1', items: ['i1'] }), [200, { ok: true }]);
});

test('through the server: a config file that cannot be written applies nothing and keeps the live config (#1408)', { timeout: 60_000 }, async (t) => {
  const hive = await boot(t, SETUP);
  await mkdir(join(hive.home, `${CONFIG_FILE}.tmp`)); // the writer's temp file: a folder in its place fails on every OS
  assert.deepEqual(await hive.post(APPLY, { id: 'p1', items: ['i1'] }), [500, { error: SAVE_MESSAGE, code: 'not_written' }]);
  const { config } = (await (await hiveFetch(`${hive.base}/settings`)).json()) as { config: Config };
  assert.equal(config.comb.workspaces[0]?.setup, undefined);
  assert.deepEqual(await hive.summary(), { workspaces: [{ workspace: WORKSPACE, proposal: { ...BY, left: 1, applied: 0, kinds: ['setup'] } }] });
});

test('through the server: an apply and a Settings save at once keep both changes (#1408)', { timeout: 60_000 }, async (t) => {
  const hive = await boot(t, SETUP);
  const answers = await Promise.all([hive.post('/settings', { prefix: 'HIVE', consoleLines: 6000 }), hive.post(APPLY, { id: 'p1', items: ['i1'] })]);
  assert.deepEqual(answers.map(([status]) => status), [200, 200]);
  const saved = await hive.saved();
  assert.deepEqual([saved.consoleLines, saved.comb.workspaces[0]?.setup], [6000, 'RUN new']);
});

test('through the server: a discard reaches the state stream and leaves the workspace quiet (#1408)', { timeout: 60_000 }, async (t) => {
  const hive = await boot(t, SETUP);
  const reader = (await hiveFetch(`${hive.base}/events`)).body?.getReader() ?? assert.fail('no stream');
  assert.deepEqual(await hive.post(`/workspaces/${WORKSPACE}/proposal/discard`, { id: 'p1' }), [200, { ok: true }]);
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes(`event: proposal\ndata: {"type":"proposal","workspace":"${WORKSPACE}"}\n\n`)) {
    const { done, value } = await reader.read();
    assert.equal(done, false, 'the stream ended first');
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  assert.deepEqual(await hive.summary(), { workspaces: [{ workspace: WORKSPACE }] });
});
