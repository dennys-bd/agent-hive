import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { activityOf } from '../src/activities.js';
import { initialState } from '../src/orchestrator.js';
import { createServer, type HiveServer } from '../src/server.js';
import { saveState } from '../src/state-store.js';
import { branchFor } from '../src/tasks.js';
import { worktreePath } from '../src/worktree.js';
import type { Exec, SettingsBody } from '../src/types.js';
import { HOST_PATHS } from './fake-machine.js';
import { tempHive, withToplevel } from './fakes.js';
import { bareTask, savedTasks, type WithWork } from './fixtures/work.js';
import { settingsBody } from './review-server.js';
import { hiveFetch, SECRET } from './secret-client.js';

// #1393: POST /tasks/:id/finish with the end's deletion on, over a hive task outside the flow and a git that lists its worktree on its branch
const SLUG = 'hive-1-task';
const ID = 'local:1';
const fixture = (worktree: string): WithWork => ({ item: { itemId: ID, id: 'HIVE-1', title: 'Task 1', body: '', url: '' }, boardColumn: '', auto: false, created: true, workspace: 'hive', stopped: true, worktree });
const BRANCH = branchFor({}, bareTask(fixture('/r')).item);
interface Started { base: string; server: HiveServer; calls: string[][]; worktree: string; git: { status: string; forcedFails: boolean } }

const postJson = (url: string, body?: unknown): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body ?? {}) });

async function start(t: TestContext): Promise<Started> {
  const { home, repo } = await tempHive(t);
  const worktree = worktreePath(HOST_PATHS, repo, SLUG);
  await mkdir(worktree, { recursive: true });
  await saveState(home, savedTasks({ ...initialState(0), localCount: 1 }, [fixture(worktree)], () => SLUG));
  const git = { status: '', forcedFails: false };
  const calls: string[][] = [];
  const exec: Exec = async (_file, args) => {
    let command = args.slice(2); // after -C <dir>
    while (command[0] === '-c') command = command.slice(2);
    calls.push(command);
    if (command[0] === 'worktree' && command[1] === 'list') return { stdout: `worktree ${repo}\nHEAD 1\nbranch refs/heads/main\n\nworktree ${worktree}\nHEAD 2\nbranch refs/heads/${BRANCH}\n` };
    if (command[0] === 'worktree' && command[1] === 'remove' && git.forcedFails) throw Object.assign(new Error('Command failed: git'), { stderr: 'fatal: locked\n' });
    if (command[0] === 'status') return { stdout: git.status };
    return { stdout: '' };
  };
  const server = createServer({ secret: SECRET, home, exec: withToplevel(exec) });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  const body: SettingsBody = { ...settingsBody(repo), end: { sources: {}, deleteActivity: true } };
  const saved = await postJson(`${base}/settings`, body);
  assert.equal(saved.status, 200, await saved.text());
  calls.length = 0;
  return { base, server, calls, worktree, git };
}
const finish = async (s: Started, body?: unknown): Promise<[number, unknown]> => {
  const res = await postJson(`${s.base}/tasks/${encodeURIComponent(ID)}/finish`, body);
  return [res.status, await res.json()];
};
const removed = (s: Started): boolean => s.calls.some((c) => c[0] === 'worktree' && c[1] === 'remove');
const kept = (s: Started): boolean => s.server.getState()!.tasks.some((task) => task.item.itemId === ID);

test('finish removes the worktree and its branch, then the task leaves (#1393)', async (t) => {
  const s = await start(t);
  assert.deepEqual(await finish(s), [200, { removed: true }]);
  assert.deepEqual([removed(s), s.calls.some((c) => c[0] === 'branch' && c.includes(BRANCH)), kept(s)], [true, true, false]);
});

test('a refusal by git changes nothing and answers its code; force goes through (#660, #1393)', async (t) => {
  const s = await start(t);
  s.git.status = ' M src/a.ts\n';
  const [status, body] = await finish(s);
  assert.deepEqual([status, (body as { removed: boolean }).removed, (body as { refused: { reason: string } }).refused.reason], [200, false, 'dirty']);
  const live = activityOf(s.server.getState()!, ID);
  assert.deepEqual([removed(s), kept(s), live?.deleting, live?.worktree], [false, true, undefined, s.worktree]);
  assert.deepEqual([await finish(s, { force: true }), kept(s)], [[200, { removed: true }], false]);
});

test('a forced removal that fails is the delete route\'s 500, and the task stays (#1393)', async (t) => {
  const s = await start(t);
  s.git.forcedFails = true;
  assert.deepEqual([(await finish(s, { force: true }))[0], kept(s)], [500, true]);
});
