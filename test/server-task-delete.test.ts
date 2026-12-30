import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { activityOf } from '../src/activities.js';
import { createServer, type HiveServer } from '../src/server.js';
import type { Exec, SettingsBody, Source, SourceSpec, State, Workspace } from '../src/types.js';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../src/types.js';
import { worktreePath } from '../src/worktree.js';
import { AUTH, bodyFlows, fakeLog, fakeSourceFactory, fakeSpawn, GITHUB_ENTRY, LOCAL_STAGES, STAGES, tempHive, withToplevel, workspacesAt } from './fakes.js';
import { HOST_PATHS } from './fake-machine.js';
import { readyOn } from './fixtures/work.js';
import { hiveFetch, SECRET } from './secret-client.js';

// #1392: excluir tarefa… on a source's task: the fake source's one task, board:I1, stopped in fila with no worker to run it. Git is a fake that
// lists its worktree and records every call after -C <dir>.
const ID = 'board:I1';
const SLUG = 'hive-1-from-ready';
const BRANCH = 'hive/1-from-ready';
const BODY: Omit<SettingsBody, 'workspaces'> = {
  prefix: 'HIVE', auth: AUTH, sources: [GITHUB_ENTRY], flows: bodyFlows(STAGES),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
  showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} }, commands: [], commandSemaphores: [],
};

interface Fake { dirty: boolean; unmerged: boolean }
interface Started { base: string; repo: string; path: string; server: HiveServer; calls: string[][]; writes: string[]; fake: Fake; save(body: Partial<SettingsBody>): Promise<void> }

const postJson = (url: string, body?: unknown): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body ?? {}) });
const answer = async (res: Promise<Response>): Promise<[number, unknown]> => { const got = await res; return [got.status, await got.json()]; };
const close = (s: Started, body?: unknown): Promise<[number, unknown]> => answer(postJson(`${s.base}/tasks/${encodeURIComponent(ID)}/close`, body));
const letIn = (s: Started, source = 'board'): Promise<[number, unknown]> =>
  answer(hiveFetch(`${s.base}/sources/${source}/kept-out/${encodeURIComponent(ID)}`, { method: 'DELETE', headers: { 'x-hive-ui': '1' } }));
const stateOf = (s: Started): State => s.server.getState()!;
const has = (s: Started): boolean => stateOf(s).tasks.some((task) => task.item.itemId === ID);
const ran = (s: Started, line: string): boolean => s.calls.some((c) => c.join(' ') === line);

async function start(t: TestContext, others: Workspace[] = []): Promise<Started> {
  const { home, repo } = await tempHive(t, 0);
  const path = worktreePath(HOST_PATHS, repo, SLUG);
  const fake: Fake = { dirty: false, unmerged: false };
  const calls: string[][] = [];
  const exec: Exec = async (_file, args) => {
    let command = args.slice(2); // after -C <dir>
    while (command[0] === '-c') command = command.slice(2);
    calls.push(command);
    if (command[0] === 'worktree' && command[1] === 'list') return { stdout: `worktree ${repo}\nHEAD 1\nbranch refs/heads/main\n\nworktree ${path}\nHEAD 2\nbranch refs/heads/${BRANCH}\n` };
    if (command[0] === 'status' && fake.dirty) return { stdout: ' M a.txt\n' };
    if (command[0] === 'merge-base' && fake.unmerged) throw Object.assign(new Error('not an ancestor'), { code: 1 });
    return { stdout: '' };
  };
  const writes: string[] = [];
  const { factory } = fakeSourceFactory();
  const sourceFactory = (spec: SourceSpec): Source => ({
    ...factory(spec), setColumn: async (itemId, column) => { writes.push(`${itemId} ${column}`); }, apply: async (itemId, action) => { writes.push(`${itemId} ${action.type}`); },
  });
  const server = createServer({ secret: SECRET, home, sourceFactory, launchPty: fakeSpawn().spawn, exec: withToplevel(exec), log: fakeLog().log });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const save = async (body: Partial<SettingsBody>): Promise<void> => {
    const res = await postJson(`${base}/settings`, { ...BODY, workspaces: [...workspacesAt(repo), ...others], ...body });
    assert.equal(res.status, 200, await res.text());
  };
  await save({});
  await server.poll();
  return { base, repo, path, server, calls, writes, fake, save };
}

// The task's own worktree on disk, as a first open leaves it; `local`: its activity in the user's checkout
async function withWorktree(s: Started, local = false): Promise<void> {
  await mkdir(s.path, { recursive: true });
  await readyOn(s.server, ID, { path: local ? s.repo : s.path, branch: local ? 'main' : BRANCH, base: null, local });
  s.calls.length = 0;
  s.writes.length = 0;
}

test('close with keepOut removes the worktree and the branch, writes nothing to the source, and no poll brings the task back until it is let in', async (t) => {
  const s = await start(t);
  await withWorktree(s);
  assert.deepEqual(await close(s, { keepOut: true }), [200, { ok: true }]);
  assert.deepEqual([ran(s, `worktree remove -- ${s.path}`), ran(s, `branch -d -- ${BRANCH}`)], [true, true]);
  assert.deepEqual([has(s), activityOf(stateOf(s), ID), stateOf(s).keptOut], [false, undefined, { board: [{ itemId: ID, id: '1' }] }]);
  await s.server.poll();
  assert.equal(has(s), false);
  assert.deepEqual(s.writes, []);
  assert.equal((await letIn(s, 'nope'))[0], 404);
  assert.deepEqual(await letIn(s), [200, { ok: true }]);
  assert.equal(has(s), false, 'no poll is forced');
  assert.equal((await letIn(s))[0], 404, 'it is not kept out any more');
  await s.server.poll();
  assert.equal(has(s), true);
});

test('only a literal true keeps the task out: anything else lets the next poll bring it back as new', async (t) => {
  const s = await start(t);
  for (const body of [undefined, { keepOut: false }, { keepOut: 'true' }, { keepOut: 1 }]) {
    assert.deepEqual(await close(s, body), [200, { ok: true }], JSON.stringify(body));
    assert.deepEqual([has(s), stateOf(s).keptOut], [false, undefined]);
    await s.server.poll();
    assert.deepEqual([has(s), activityOf(stateOf(s), ID)], [true, undefined]);
  }
});

test('a git refusal answers 409 with its code and fields, keeps the task and its activity unmarked, and records nothing', async (t) => {
  const s = await start(t);
  await withWorktree(s);
  s.fake.dirty = true;
  const [status, body] = await close(s, { keepOut: true });
  assert.deepEqual([status, (body as { refused: unknown }).refused], [409, { reason: 'dirty', path: s.path, files: ' M a.txt' }]);
  s.fake.dirty = false;
  s.fake.unmerged = true;
  assert.deepEqual(((await close(s, { keepOut: true }))[1] as { refused: { reason: string } }).refused.reason, 'unmerged');
  assert.equal(s.calls.some((c) => c[1] === 'remove' || c[0] === 'branch' && c[1] === '-d'), false);
  assert.deepEqual([has(s), activityOf(stateOf(s), ID)?.worktree, activityOf(stateOf(s), ID)?.deleting, stateOf(s).keptOut], [true, s.path, undefined, undefined]);
});

test('a local activity runs no git: the checkout stays, the task goes', async (t) => {
  const s = await start(t);
  await withWorktree(s, true);
  assert.deepEqual(await close(s, { keepOut: true }), [200, { ok: true }]);
  assert.deepEqual([s.calls, has(s)], [[], false]);
});

test('a task being set up answers 409 and stays', async (t) => {
  const s = await start(t);
  await s.server.dispatch({ type: 'createActivity', taskId: ID });
  await s.server.dispatch({ type: 'setupStarted', activityId: activityOf(stateOf(s), ID)!.id, consoleId: 'C1', rows: [] });
  assert.deepEqual(await close(s), [409, { error: 'o setup desta tarefa ainda está em andamento' }]);
  assert.equal(has(s), true);
});

test('a task whose source was removed loses the worktree in the workspace its activity was born in, among several', async (t) => {
  const other = { ...workspacesAt((await tempHive(t, 0)).repo)[0], name: 'other', color: '#3366cc' };
  const s = await start(t, [other]);
  await withWorktree(s);
  await s.save({ sources: [], flows: bodyFlows(LOCAL_STAGES) });
  await s.server.poll();
  assert.equal(stateOf(s).tasks[0].outOfListing, 'gone');
  assert.deepEqual(await close(s, { keepOut: true }), [200, { ok: true }]);
  assert.equal(ran(s, `worktree remove -- ${s.path}`), true);
  assert.deepEqual([has(s), stateOf(s).keptOut], [false, undefined], 'no source left to bring it back');
});
