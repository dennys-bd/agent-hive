import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { initialState } from '../src/orchestrator.js';
import { createServer } from '../src/server.js';
import { saveState } from '../src/state-store.js';
import { worktreePath } from '../src/worktree.js';
import type { Task, Exec, SettingsBody, WorktreeRow } from '../src/types.js';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../src/types.js';
import { bodyFlows, LOCAL_STAGES, workspacesAt, tempHive, withToplevel } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { savedTasks, type WithWork } from './fixtures/work.js';
import { tempDir } from './temp-dir.js';
import { fakeMachine, fakeWsl, HOST_PATHS, wslMachines } from './fake-machine.js';

// GET /activities/worktrees (#586) over a Comb with no source and no worker: its tasks are local ones saved in state.json before the first save.
// git is a fake that answers the merge-base, the commit count and the status, fails in the worktree `broken` names, and records every call.
const MERGE_BASE = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const STATUS = [' M src/a.ts', '?? notes.md', 'D  old.txt', ''].join('\n');
const task = (n: number, extra: Partial<WithWork> = {}): WithWork => ({
  item: { itemId: `local:${n}`, id: `HIVE-${n}`, title: `Task ${n}`, body: '', url: '' }, stage: 'fila', boardColumn: '', auto: true, created: true, workspace: 'hive', ...extra,
});
// The slug a saved activity carries (#629): the one the worktree paths below name
const SLUG_OF = (c: Task): string => `hive-${c.item.id.replace('HIVE-', '')}-task`;

interface Rows { base: string; repo: string; calls: string[][] }

const postJson = (url: string, body?: unknown): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body ?? {}) });
const get = (f: Rows): Promise<Response> => hiveFetch(`${f.base}/activities/worktrees`, { headers: { 'x-hive-ui': '1' } });

const settingsBody = (repo: string): SettingsBody => ({ prefix: 'HIVE', workspaces: workspacesAt(repo), sources: [], flows: bodyFlows(LOCAL_STAGES), onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, commandSemaphores: [], trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} }, commands: [] });

// The server over `home` with `exec`, its settings saved, and git's calls of the save cleared
async function serve(t: TestContext, home: string, repo: string, exec: Exec, calls: string[][]): Promise<string> {
  const server = createServer({ secret: SECRET, home, exec: withToplevel(exec) });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await postJson(`${base}/settings`, settingsBody(repo))).status, 200);
  calls.length = 0; // whatever the save ran is not the route's
  return base;
}

// Every task with a worktree still on disk gets its directory: the post-poll check marks a missing one gone (#208).
async function startRows(t: TestContext, tasks: (repo: string) => WithWork[], brokenSlug?: string, onCall?: (args: string[]) => Promise<void>): Promise<Rows> {
  const { home, repo } = await tempHive(t);
  const saved = tasks(repo);
  for (const c of saved) if (c.worktree !== undefined && !c.worktreeGone) await mkdir(c.worktree, { recursive: true });
  await saveState(home, savedTasks({ ...initialState(0), localCount: saved.length }, saved, SLUG_OF)); // #629: each worktree on its activity
  const broken = brokenSlug === undefined ? undefined : worktreePath(HOST_PATHS, repo, brokenSlug);
  const calls: string[][] = [];
  const exec: Exec = async (_file, args) => {
    calls.push(args);
    await onCall?.(args);
    if (args[1] === broken) throw Object.assign(new Error('Command failed: git'), { stderr: 'fatal: not a git repository\n' });
    if (args.includes('merge-base')) return { stdout: `${MERGE_BASE}\n` };
    if (args.includes('rev-list')) return { stdout: '2\n' };
    if (args.includes('status')) return { stdout: STATUS };
    return { stdout: '' };
  };
  return { base: await serve(t, home, repo, exec, calls), repo, calls };
}

test('GET /activities/worktrees answers a task with a worktree on disk with its changed files and its commits ahead of the diff\'s base, running git in the worktree the slug names; a task with none answers no row and runs no git (#586)', async (t) => {
  const f = await startRows(t, (repo) => [
    task(1, { worktree: worktreePath(HOST_PATHS, repo, 'hive-1-task') }),
    task(2),
    task(3, { worktree: worktreePath(HOST_PATHS, repo, 'hive-3-task'), worktreeGone: true }),
  ]);
  const worktree = worktreePath(HOST_PATHS, f.repo, 'hive-1-task');
  const res = await get(f);
  assert.deepEqual([res.status, await res.json()], [200, [{ itemId: 'local:1', changed: 3, ahead: 2 }]]);
  assert.deepEqual(f.calls, [
    ['-C', worktree, 'merge-base', '--end-of-options', 'HEAD', 'origin/HEAD'],
    ['-C', worktree, '-c', 'core.fsmonitor=false', 'status', '--porcelain'],
    ['-C', worktree, 'rev-list', '--count', '--end-of-options', `${MERGE_BASE}..HEAD`],
  ], 'argv, no shell; nothing for tasks 2 and 3');
});

test('GET /activities/worktrees?task= answers that task alone, with the uncommitted files of each nested repo; an unknown task answers none (#1393)', async (t) => {
  const f = await startRows(t, (repo) => [task(1, { worktree: worktreePath(HOST_PATHS, repo, 'hive-1-task') }), task(2, { worktree: worktreePath(HOST_PATHS, repo, 'hive-2-task') })]);
  await mkdir(join(f.repo, 'docs'), { recursive: true });
  await mkdir(join(worktreePath(HOST_PATHS, f.repo, 'hive-1-task'), 'docs', '.git'), { recursive: true });
  const workspaces = workspacesAt(f.repo).map((w) => ({ ...w, nestedRepos: ['docs'] }));
  const saved = await postJson(`${f.base}/settings`, { ...settingsBody(f.repo), workspaces });
  assert.equal(saved.status, 200, await saved.text());
  const one = (id: string): Promise<Response> => hiveFetch(`${f.base}/activities/worktrees?task=${encodeURIComponent(id)}`, { headers: { 'x-hive-ui': '1' } });
  assert.deepEqual(await (await one('local:1')).json(), [{ itemId: 'local:1', changed: 3, ahead: 2, nested: [{ path: 'docs', uncommitted: 3 }] }]);
  assert.deepEqual(await (await one('local:9')).json(), []);
});

test('GET /activities/worktrees leaves out a task git cannot read and still answers the others (#586)', async (t) => {
  const f = await startRows(t, (repo) => [
    task(1, { worktree: worktreePath(HOST_PATHS, repo, 'hive-1-task') }),
    task(2, { worktree: worktreePath(HOST_PATHS, repo, 'hive-2-task') }),
  ], 'hive-2-task');
  const res = await get(f);
  assert.deepEqual([res.status, await res.json()], [200, [{ itemId: 'local:1', changed: 3, ahead: 2 }]]);
});

test('GET /activities/worktrees counts from the task\'s chosen base, passed after --end-of-options, and reads a checkout task in the workspace\'s checkout (#586)', async (t) => {
  const f = await startRows(t, (repo) => [
    task(1, { worktree: worktreePath(HOST_PATHS, repo, 'hive-1-task'), base: { ref: 'feature/x', tellWorker: false } }),
    task(2, { local: true }),
  ]);
  const res = await get(f);
  assert.deepEqual(await res.json(), [{ itemId: 'local:1', changed: 3, ahead: 2 }, { itemId: 'local:2', changed: 3, ahead: 2 }]);
  assert.deepEqual(f.calls.filter((args) => args.includes('merge-base')), [
    ['-C', worktreePath(HOST_PATHS, f.repo, 'hive-1-task'), 'merge-base', '--end-of-options', 'HEAD', 'feature/x'],
    ['-C', f.repo, 'merge-base', '--end-of-options', 'HEAD', 'origin/HEAD'],
  ]);
});

test('GET /activities/worktrees reads at most four tasks at once, so many activities never fan out into a burst of git (#586)', async (t) => {
  let inFlight = 0;
  let most = 0;
  // a task is in flight from its merge-base to its rev-list, the first and the last of its three git calls
  const onCall = async (args: string[]): Promise<void> => {
    if (args.includes('merge-base')) most = Math.max(most, ++inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (args.includes('rev-list')) inFlight -= 1;
  };
  const f = await startRows(t, (repo) => [1, 2, 3, 4, 5, 6].map((n) => task(n, { worktree: worktreePath(HOST_PATHS, repo, `hive-${n}-task`) })), undefined, onCall);
  const res = await get(f);
  assert.equal(((await res.json()) as unknown[]).length, 6);
  assert.equal(most, 4);
});

// #747: GET /worktrees over the configured `hive`, whose repo lists one worktree no task owns, and task 7 stopped in `gone`, a workspace no
// longer in Settings, whose repo is a folder of its own (or, with sameRepo, the configured repo itself). listFails fails only the listing of
// the rows, not strandedRepo's check; liveOwner gives the same folder to task 8 of `hive` too (sameRepo only).
const GONE_SLUG = 'hive-7-task';
const ORPHAN_SLUG = 'hive-5-orphan';
async function startGone(t: TestContext, { listFails = false, sameRepo = false, liveOwner = false } = {}): Promise<{ base: string; repo: string; gone: string }> {
  const { home, repo } = await tempHive(t);
  const gone = sameRepo ? repo : await tempDir(t, 'gone-');
  await mkdir(join(gone, '.git'), { recursive: true });
  const worktree = worktreePath(HOST_PATHS, gone, GONE_SLUG);
  await mkdir(worktree, { recursive: true });
  await saveState(home, savedTasks({ ...initialState(0), localCount: 7 }, [task(7, { workspace: 'gone', worktree, stopped: true }), ...(liveOwner ? [task(8, { worktree, stopped: true })] : [])], () => GONE_SLUG));
  const goneListing = `worktree ${worktree}\nHEAD 2\n`;
  const listings: Record<string, string> = sameRepo
    ? { [repo]: `worktree ${repo}\nHEAD 1\n\nworktree ${worktreePath(HOST_PATHS, repo, ORPHAN_SLUG)}\nHEAD 2\n\n${goneListing}` }
    : { [repo]: `worktree ${repo}\nHEAD 1\n\nworktree ${worktreePath(HOST_PATHS, repo, ORPHAN_SLUG)}\nHEAD 2\n`, [gone]: `worktree ${gone}\nHEAD 1\n\n${goneListing}` };
  const calls: string[][] = [];
  const exec: Exec = async (_file, args) => {
    calls.push(args);
    const isListing = args.includes('worktree') && args.includes('list');
    if (isListing && listFails && args[1] === gone && !args.includes('core.fsmonitor=false')) throw Object.assign(new Error('Command failed: git'), { stderr: 'fatal: bad object\n' });
    return { stdout: isListing ? (listings[args[1] ?? ''] ?? '') : '' };
  };
  return { base: await serve(t, home, repo, exec, calls), repo, gone };
}
const worktreesOf = async (base: string): Promise<[number, WorktreeRow[]]> => {
  const res = await hiveFetch(`${base}/worktrees`, { headers: { 'x-hive-ui': '1' } });
  return [res.status, (await res.json()) as WorktreeRow[]];
};

test('GET /worktrees lists a removed workspace\'s task worktree under its name with its task and workspaceGone, after the configured workspaces\' rows (#747)', async (t) => {
  const f = await startGone(t);
  const [status, rows] = await worktreesOf(f.base);
  assert.equal(status, 200);
  assert.deepEqual(rows.map((r) => [r.workspace, r.slug, r.orphan, r.task?.id, r.workspaceGone]), [
    ['hive', ORPHAN_SLUG, 'noTask', undefined, undefined],
    ['gone', GONE_SLUG, undefined, 'local:7', true],
  ]);
  assert.equal(rows[1]?.path, worktreePath(HOST_PATHS, f.gone, GONE_SLUG));
});

test('GET /worktrees still answers the configured rows when a removed workspace\'s listing fails, without its row (#747)', async (t) => {
  const f = await startGone(t, { listFails: true });
  const [status, rows] = await worktreesOf(f.base);
  assert.equal(status, 200);
  assert.deepEqual(rows.map((r) => [r.workspace, r.slug]), [['hive', ORPHAN_SLUG]]);
});

test('GET /worktrees lists a stranded worktree once, under the removed workspace, when a configured workspace shares its repo (#747)', async (t) => {
  const f = await startGone(t, { sameRepo: true });
  const [status, rows] = await worktreesOf(f.base);
  assert.equal(status, 200);
  assert.deepEqual(rows.map((r) => [r.workspace, r.slug, r.orphan, r.workspaceGone]), [
    ['hive', ORPHAN_SLUG, 'noTask', undefined],
    ['gone', GONE_SLUG, undefined, true],
  ]);
});

test('GET /worktrees keeps a configured task\'s row and drops the stranded one when both name the same folder (#747)', async (t) => {
  const f = await startGone(t, { sameRepo: true, liveOwner: true });
  const [status, rows] = await worktreesOf(f.base);
  assert.equal(status, 200);
  assert.deepEqual(rows.map((r) => [r.workspace, r.slug, r.orphan, r.task?.id, r.workspaceGone]), [
    ['hive', ORPHAN_SLUG, 'noTask', undefined, undefined],
    ['hive', GONE_SLUG, undefined, 'local:8', undefined],
  ]);
});

// #932: hive at a temp repo on the host, site at /home/u/site on wsl:X, docs at /home/u/docs on wsl:Y, which stops when the test says. git on
// each machine records its argv; X's lists one orphan worktree and has hive/x out
const ORPHAN = 'hive-9-gone';
interface OnMachines { base: string; onHost: string[][]; onX: string[][]; stopY(): void }
async function serveOnMachines(t: TestContext): Promise<OnMachines> {
  const { home, repo } = await tempHive(t);
  const onHost: string[][] = [];
  const onX: string[][] = [];
  let isYDown = false;
  const hostGit: Exec = async (_file, args) => { onHost.push(args); return { stdout: '' }; };
  const xGit: Exec = async (_file, args) => {
    onX.push(args);
    if (args.includes('--show-current')) return { stdout: 'hive/x\n' };
    const listing = `worktree /home/u/site\nHEAD 1111\nbranch refs/heads/main\n\nworktree /home/u/site/.hive/worktrees/${ORPHAN}\nHEAD 3333\nbranch refs/heads/hive/9-gone\n`;
    return { stdout: args.includes('list') ? listing : '' };
  };
  const machines = wslMachines(fakeMachine({ exec: hostGit }), { X: fakeWsl('X', { exec: xGit }), Y: fakeWsl('Y', { isDown: () => isYDown }) });
  const server = createServer({ secret: SECRET, home, exec: withToplevel(hostGit), machines });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  const [hive] = workspacesAt(repo);
  const workspaces = [hive, { ...hive, name: 'site', path: '/home/u/site', machine: 'wsl:X' }, { ...hive, name: 'docs', path: '/home/u/docs', machine: 'wsl:Y' }];
  assert.equal((await postJson(`${base}/settings`, { ...settingsBody(repo), workspaces })).status, 200);
  onHost.length = 0;
  onX.length = 0;
  return { base, onHost, onX, stopY: () => { isYDown = true; } };
}
const getUi = (url: string): Promise<Response> => hiveFetch(url, { headers: { 'x-hive-ui': '1' } });
const inSite = (calls: string[][]): boolean => calls.some((args) => args[1] === '/home/u/site');

test('GET /worktrees and /workspaces/branches read each workspace on its machine; a machine gone unavailable drops its rows and the others answer (#932)', async (t) => {
  const f = await serveOnMachines(t);
  const listed = await getUi(`${f.base}/worktrees`);
  assert.equal(listed.status, 200);
  assert.deepEqual(((await listed.json()) as WorktreeRow[]).filter((row) => row.workspace === 'site').map((row) => row.slug), [ORPHAN]);
  assert.deepEqual([inSite(f.onX), inSite(f.onHost)], [true, false], 'site\'s git ran on wsl:X only');
  assert.deepEqual(await (await getUi(`${f.base}/workspaces/branches`)).json(), [{ name: 'hive', branch: null }, { name: 'site', branch: 'hive/x' }, { name: 'docs', branch: null }]);
  f.stopY();
  const down = await getUi(`${f.base}/worktrees`);
  assert.deepEqual([down.status, ((await down.json()) as WorktreeRow[]).some((row) => row.workspace === 'site')], [200, true]);
});

test('removing a wsl:X workspace\'s orphan worktree runs its git on the distro, never the host; on a stopped machine it is that machine\'s 409 (#932)', async (t) => {
  const f = await serveOnMachines(t);
  await postJson(`${f.base}/worktrees/site/${ORPHAN}/remove`, {});
  assert.deepEqual([inSite(f.onX), inSite(f.onHost)], [true, false]);
  f.stopY();
  const down = await postJson(`${f.base}/worktrees/docs/${ORPHAN}/remove`, {});
  assert.deepEqual([down.status, await down.json()], [409, { error: 'machine wsl:Y is unavailable: not_windows', code: 'machine_unavailable', machine: 'wsl:Y', reason: 'not_windows' }]);
});
