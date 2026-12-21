import { execFile } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { RecordInput } from '../src/facts.js';
import { workspaceProtocolPaths } from '../src/hooks-settings.js';
import { BODY_MESSAGE, DESCRIPTION_MESSAGE, MEMORY_FULL_MESSAGE, MEMORY_KIND_MESSAGE, MEMORY_SECRET_MESSAGE, memoryPath } from '../src/memory.js';
import { STAGE_PROTOCOL } from '../src/protocol.js';
import { createServer } from '../src/server.js';
import { CAP_MESSAGE, UNKNOWN_WORKSPACE_MESSAGE } from '../src/server-memory.js';
import type { Config, MemoryEntry, MemoryFile, MemoryKind, MemoryView, SettingsBody, Workspace } from '../src/types.js';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, MEMORY_BODY_MAX, MEMORY_DESCRIPTION_MAX, SHUTDOWN_IDLE_DEFAULT } from '../src/types.js';
import { bodyFlows, AUTH, GITHUB_ENTRY, STAGES, WORKSPACE, fakeFacts, fakeSourceFactory, fakeSpawn, tempHive, workspacesAt, withToplevel } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// The memory dialog's routes (#797), end to end against a configured Hive with one workspace and no worker
const BODY: Omit<SettingsBody, 'workspaces'> = {
  prefix: 'HIVE', auth: AUTH, sources: [GITHUB_ENTRY], flows: bodyFlows(STAGES),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} }, commands: [], commandSemaphores: [],
};
const EMPTY_VIEW = { entries: [], history: [], used: 0, cap: 4000, descriptionMax: MEMORY_DESCRIPTION_MAX, bodyMax: MEMORY_BODY_MAX }; // workspacesAt's memoryCap
type MemoryChanged = Extract<RecordInput, { event: 'memory.changed' }>;

const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<Response> =>
  hiveFetch(url, { method, headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const refused = async (res: Promise<Response>, status: number, body: Record<string, string>, why: string): Promise<void> => {
  const answer = await res;
  assert.deepEqual([answer.status, await answer.json()], [status, body], why);
};

const answer = async (res: Promise<Response>): Promise<[number, unknown]> => {
  const done = await res;
  return [done.status, await done.json()];
};
const configFile = (home: string): string => join(home, 'hive.config.json');
const saved = async (home: string): Promise<Config> => JSON.parse(await readFile(configFile(home), 'utf8')) as Config;
// The saved file rewritten compact: every save writes it back indented, so an unchanged text proves nothing was written (#404's helper)
async function compact(home: string): Promise<string> {
  const text = JSON.stringify(JSON.parse(await readFile(configFile(home), 'utf8')));
  await writeFile(configFile(home), text);
  return text;
}

async function start(t: TestContext, memoryCap = 4000, more: Workspace[] = []): Promise<{ base: string; url: string; home: string; records: RecordInput[] }> {
  const { home, repo } = await tempHive(t);
  const { facts, records } = fakeFacts(); // no facts.jsonl of the server's own: the stats test writes it
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, facts, exec: withToplevel(async () => ({ stdout: '' })) });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await send('POST', `${base}/settings`, { ...BODY, workspaces: [...workspacesAt(repo).map((w) => ({ ...w, memoryCap })), ...more] })).status, 200);
  return { base, url: `${base}/workspaces/${WORKSPACE}/memory`, home, records };
}

// #684: a memory with a history, written as the store writes it; the routes read the file on every call, so the server needs no restart
const AT = '2026-11-06T10:00:00.000Z';
const lesson = (n: number, kind: MemoryKind, description: string, uses = 0): MemoryEntry =>
  ({ id: `m-${n}`, kind, description, body: `body of m-${n}`, origin: { task: '812', stage: 'build' }, at: AT, uses });
const ENTRIES = [lesson(1, 'pref', 'pnpm test is the only gate', 2), lesson(3, 'fact', 'specs are written in English')];
async function withHistory(home: string, entries: MemoryEntry[] = ENTRIES): Promise<void> {
  const file: MemoryFile = {
    nextId: 4, nextChangeId: 3, entries,
    history: [
      { id: 'h-1', entry: lesson(2, 'avoid', 'never edit dist/ by hand'), action: 'removed', by: { task: '813', stage: 'build' }, why: 'dist is no longer committed', at: AT },
      { id: 'h-2', entry: lesson(1, 'fact', 'pnpm test is the gate'), action: 'revised', by: 'local', why: 'CI runs the same gate', at: AT },
    ],
  };
  const path = memoryPath(home, WORKSPACE);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(file));
}
const memoryChanged = (records: RecordInput[]): MemoryChanged[] => records.filter((r): r is MemoryChanged => r.event === 'memory.changed');

test('GET lists the workspace memory with its size, cap and lesson limit; POST adds a lesson of the user, PUT edits it keeping its origin, DELETE removes it; each write answers the new view, rewrites the protocol files and writes memory.changed by the user (#797)', async (t) => {
  const { url, home, records } = await start(t);
  const { stage } = workspaceProtocolPaths(home, WORKSPACE);
  assert.deepEqual(await (await hiveFetch(url)).json(), EMPTY_VIEW);
  const added = (await (await send('POST', url, { kind: 'fact', description: ' pnpm test is the gate ', body: ' Run it before a commit.\n\tCI runs it too. ' })).json()) as MemoryView;
  assert.deepEqual([added.entries.map((e) => [e.id, e.kind, e.description, e.body, e.origin, e.uses]), added.used], [[['m-1', 'fact', 'pnpm test is the gate', 'Run it before a commit.\n\tCI runs it too.', 'user', 0]], 21]);
  const edited = (await (await send('PUT', `${url}/m-1`, { kind: 'avoid', description: 'never skip pnpm test', body: 'it is the gate' })).json()) as MemoryView;
  assert.deepEqual(edited.entries.map((e) => [e.id, e.kind, e.description, e.body, e.origin]), [['m-1', 'avoid', 'never skip pnpm test', 'it is the gate', 'user']]);
  assert.ok(!(await readFile(stage, 'utf8')).includes('CI runs it too'), 'no body in the protocol file');
  assert.ok((await readFile(stage, 'utf8')).endsWith('### Avoid\n- [m-1] never skip pnpm test\n'));
  assert.deepEqual(await (await send('DELETE', `${url}/m-1`)).json(), EMPTY_VIEW);
  assert.equal(await readFile(stage, 'utf8'), STAGE_PROTOCOL);
  const changed = records.filter((r): r is MemoryChanged => r.event === 'memory.changed');
  assert.deepEqual(changed.map((r) => [r.action, r.kind, r.by, r.id, r.entries, r.workspace]), [
    ['added', 'fact', 'user', 'm-1', 1, WORKSPACE], ['edited', 'avoid', 'user', 'm-1', 1, WORKSPACE], ['removed', 'avoid', 'user', 'm-1', 0, WORKSPACE],
  ]);
  assert.ok(!JSON.stringify(records).includes('pnpm test'), 'no lesson text in any record');
});

test('an unknown workspace or lesson is 404, a bad kind, a bad description, a bad body or a secret 400 and a lesson past the cap 409, each with its code and nothing written (#797)', async (t) => {
  const { base, url } = await start(t);
  await refused(hiveFetch(`${base}/workspaces/ghost/memory`), 404, { error: UNKNOWN_WORKSPACE_MESSAGE }, 'GET, unknown workspace');
  await refused(send('POST', `${base}/workspaces/ghost/memory`, { kind: 'fact', description: 'x', body: 'y' }), 404, { error: UNKNOWN_WORKSPACE_MESSAGE }, 'POST, unknown workspace');
  const gone = { error: "no lesson m-9 in this workspace's memory", code: 'unknown_memory' };
  await refused(send('PUT', `${url}/m-9`, { kind: 'fact', description: 'x', body: 'y' }), 404, gone, 'PUT, unknown lesson');
  await refused(send('DELETE', `${url}/m-9`), 404, gone, 'DELETE, unknown lesson');
  await refused(send('POST', url, { kind: 'correction', description: 'x', body: 'y' }), 400, { error: MEMORY_KIND_MESSAGE, code: 'bad_memory' }, 'a kind');
  await refused(send('POST', url, { kind: 'fact', description: 'a\nb', body: 'x' }), 400, { error: DESCRIPTION_MESSAGE, code: 'bad_memory' }, 'two lines');
  await refused(send('POST', url, { kind: 'fact', body: 'x' }), 400, { error: DESCRIPTION_MESSAGE, code: 'bad_memory' }, 'no description');
  await refused(send('POST', url, { kind: 'fact', description: 'x' }), 400, { error: BODY_MESSAGE, code: 'bad_memory' }, 'no body');
  await refused(send('PUT', `${url}/m-9`, { kind: 'fact', description: 'x', body: 7 }), 400, { error: BODY_MESSAGE, code: 'bad_memory' }, 'a body that is no string');
  await refused(send('POST', url, { kind: 'fact', description: 'x', body: `key ${'Zx9'.repeat(11)}` }), 400, { error: MEMORY_SECRET_MESSAGE, code: 'memory_secret' }, 'a secret in the body');
  assert.deepEqual(((await (await hiveFetch(url)).json()) as MemoryView).entries, [], 'nothing written');
  let last: Response | undefined;
  for (let n = 1; n <= 30; n += 1) last = await send('POST', url, { kind: 'fact', description: `lesson ${n} ${'y'.repeat(138)}`, body: 'b' }); // about 148 each: past 4,000 before 30
  await refused(Promise.resolve(last as Response), 409, { error: MEMORY_FULL_MESSAGE, code: 'memory_full' }, 'past the cap');
});

test('GET …/memory/stats reads every generation of facts.jsonl, oldest first, for the workspace\'s last 7 days, skipping a bad line; an unknown workspace is 404 (#797, #93)', async (t) => {
  const { base, url, home } = await start(t);
  await send('POST', url, { kind: 'fact', description: 'pnpm test is the gate', body: 'it runs lint and both runners' }); // m-1
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const line = (record: Record<string, unknown>): string => `${JSON.stringify({ schema_version: 1, ts: at, level: 'info', ...record })}\n`;
  const spawned = (task: string, session: string): string =>
    line({ event: 'run.spawned', workspace: WORKSPACE, worker: 1, memory_ids: ['m-1'], memory_chars: 400, task, stage: 'fila', session_id: session });
  await writeFile(join(home, 'facts.jsonl.2'), spawned('1', 's0'));
  await writeFile(join(home, 'facts.jsonl.1'), spawned('2', 's1'));
  await writeFile(join(home, 'facts.jsonl'), `${line({ event: 'memory.recalled', workspace: WORKSPACE, id: 'm-1', kind: 'fact', uses: 1, session_id: 's1' })}{"workspace": broken\n`);
  // last is .1's run: read in any other order, the last run would be .2's, whose session read nothing
  assert.deepEqual(await (await hiveFetch(`${url}/stats`)).json(), { runs: 2, read: 1, tokensPerRun: 100, last: { at, task: '2', stage: 'fila', read: 1 } });
  await refused(hiveFetch(`${base}/workspaces/ghost/memory/stats`), 404, { error: UNKNOWN_WORKSPACE_MESSAGE }, 'unknown workspace');
});

test('the routes answer and enforce the workspace\'s own memoryCap: the view carries it, a POST or a PUT that grows the sum past it is 409, a shrink passes (#73)', async (t) => {
  const { url } = await start(t, 500);
  assert.deepEqual(await (await hiveFetch(url)).json(), { ...EMPTY_VIEW, cap: 500 });
  for (const [c, n] of [['a', 150], ['b', 150], ['c', 150], ['d', 50]] as const) assert.equal((await send('POST', url, { kind: 'fact', description: c.repeat(n), body: 'b'.repeat(4000) })).status, 200); // exactly 500
  const full = { error: MEMORY_FULL_MESSAGE, code: 'memory_full' };
  await refused(send('POST', url, { kind: 'fact', description: 'e', body: 'x' }), 409, full, 'one more character than the cap');
  await refused(send('PUT', `${url}/m-4`, { kind: 'fact', description: 'd'.repeat(51), body: 'x' }), 409, full, 'an edit that grows the sum past the cap');
  const shrunk = (await (await send('PUT', `${url}/m-1`, { kind: 'fact', description: 'short', body: 'x' })).json()) as MemoryView;
  assert.deepEqual([shrunk.used, shrunk.cap], [355, 500]);
});

test('PUT …/memory/cap saves the workspace\'s new memoryCap to hive.config.json through the settings save, every other workspace and key as it was, and the view answers it; the same cap answers ok and writes nothing (#115)', async (t) => {
  const other = await tempDir(t, 'other-');
  await promisify(execFile)('git', ['init', '--quiet', other]);
  const web: Workspace = { name: 'web', path: other, env: { PORT: '8' }, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 9000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' };
  const { url, home } = await start(t, 4000, [web]);
  const before = await saved(home);
  assert.deepEqual(await answer(send('PUT', `${url}/cap`, { cap: 6000 })), [200, { ok: true }]);
  const [hive, rest] = before.comb.workspaces;
  assert.deepEqual(await saved(home), { ...before, comb: { ...before.comb, workspaces: [{ ...hive, memoryCap: 6000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }, rest] } });
  assert.equal(((await (await hiveFetch(url)).json()) as MemoryView).cap, 6000, 'the live config has it: the view and the next write use it');
  const text = await compact(home);
  assert.deepEqual(await answer(send('PUT', `${url}/cap`, { cap: 6000 })), [200, { ok: true }]);
  assert.equal(await readFile(configFile(home), 'utf8'), text, 'no write');
});

test('PUT …/memory/cap refuses a cap that is not an integer from 300 to 20000 with cap_range and an unknown workspace with 404, writing nothing; the lesson edit never reads cap as a lesson id (#115)', async (t) => {
  const { base, url, home } = await start(t);
  const text = await compact(home);
  const range = { error: CAP_MESSAGE, code: 'cap_range' };
  // {} would be the lesson PUT's bad_memory (MEMORY_KIND_MESSAGE) if Express matched …/:id first
  for (const cap of [299, 20001, 4000.5, '6000', null, undefined]) await refused(send('PUT', `${url}/cap`, cap === undefined ? {} : { cap }), 400, range, String(cap));
  await refused(send('PUT', `${base}/workspaces/ghost/memory/cap`, { cap: 6000 }), 404, { error: UNKNOWN_WORKSPACE_MESSAGE }, 'unknown workspace');
  assert.equal(await readFile(configFile(home), 'utf8'), text, 'no write');
});

test('PUT …/memory/cap before a setup answers 409 as every memory route does, and writes no file (#115)', async (t) => {
  const { home } = await tempHive(t);
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, facts: fakeFacts().facts, exec: withToplevel(async () => ({ stdout: '' })) });
  const port = await server.listen(0);
  t.after(() => server.close());
  assert.equal((await send('PUT', `http://127.0.0.1:${port}/workspaces/${WORKSPACE}/memory/cap`, { cap: 6000 })).status, 409);
  await assert.rejects(readFile(configFile(home)), 'no file');
});

test('POST …/history/:id/restore puts a removed lesson back whole under its id, in id order, and the change leaves the history; it rewrites the protocol files and writes memory.changed restored by the user with no text (#684)', async (t) => {
  const { url, home, records } = await start(t);
  await withHistory(home);
  const [status, body] = await answer(send('POST', `${url}/history/h-1/restore`));
  const view = body as MemoryView;
  assert.equal(status, 200);
  assert.deepEqual(view.entries, [ENTRIES[0], lesson(2, 'avoid', 'never edit dist/ by hand'), ENTRIES[1]]);
  assert.deepEqual([view.history.map((c) => c.id), view.used], [['h-2'], 78]); // 26 + 24 + 28
  assert.ok((await readFile(workspaceProtocolPaths(home, WORKSPACE).stage, 'utf8')).includes('- [m-2] never edit dist/ by hand'));
  assert.deepEqual(memoryChanged(records).map((r) => [r.action, r.kind, r.by, r.id, r.entries, r.used, r.workspace]), [['restored', 'avoid', 'user', 'm-2', 3, 78, WORKSPACE]]);
  const all = JSON.stringify(records);
  for (const text of ['never edit dist/', 'body of m-2', 'no longer committed']) assert.ok(!all.includes(text), text);
});

test('restoring a revised change puts the lesson as it was over the current one, keeping the current uses (#684)', async (t) => {
  const { url, home, records } = await start(t);
  await withHistory(home);
  const view = (await (await send('POST', `${url}/history/h-2/restore`)).json()) as MemoryView;
  assert.deepEqual([view.entries, view.history.map((c) => c.id)], [[{ ...lesson(1, 'fact', 'pnpm test is the gate'), uses: 2 }, ENTRIES[1]], ['h-1']]);
  assert.deepEqual(memoryChanged(records).map((r) => [r.action, r.kind, r.by, r.id]), [['restored', 'fact', 'user', 'm-1']]);
});

test('a restore past the workspace\'s cap is 409 memory_full, the lessons and the history stay as they were and no fact is written (#684)', async (t) => {
  const { url, home, records } = await start(t, 300);
  const full = [lesson(1, 'pref', 'a'.repeat(150)), lesson(3, 'fact', 'c'.repeat(150))]; // exactly 300
  await withHistory(home, full);
  await refused(send('POST', `${url}/history/h-1/restore`), 409, { error: MEMORY_FULL_MESSAGE, code: 'memory_full' }, 'past the cap');
  const view = (await (await hiveFetch(url)).json()) as MemoryView;
  assert.deepEqual([view.entries, view.history.map((c) => c.id)], [full, ['h-1', 'h-2']]);
  assert.deepEqual(memoryChanged(records), []);
});

test('DELETE …/history/:id takes the change out of the history and answers the view, the lessons as they were and no fact written (#684)', async (t) => {
  const { url, home, records } = await start(t);
  await withHistory(home);
  const view = (await (await send('DELETE', `${url}/history/h-1`)).json()) as MemoryView;
  assert.deepEqual([view.entries, view.history.map((c) => c.id)], [ENTRIES, ['h-2']]);
  assert.deepEqual(memoryChanged(records), []);
});

test('both history routes answer 404 for an unknown workspace and for an unknown change, writing nothing (#684)', async (t) => {
  const { base, url, home } = await start(t);
  await withHistory(home);
  for (const [method, path] of [['POST', '/history/h-1/restore'], ['DELETE', '/history/h-1']] as const) {
    await refused(send(method, `${base}/workspaces/ghost/memory${path}`), 404, { error: UNKNOWN_WORKSPACE_MESSAGE }, `${method}, unknown workspace`);
  }
  const gone = { error: "no change h-9 in this workspace's memory", code: 'unknown_memory' };
  await refused(send('POST', `${url}/history/h-9/restore`), 404, gone, 'restore, unknown change');
  await refused(send('DELETE', `${url}/history/h-9`), 404, gone, 'discard, unknown change');
  assert.deepEqual(((await (await hiveFetch(url)).json()) as MemoryView).history.map((c) => c.id), ['h-1', 'h-2'], 'nothing written');
});
