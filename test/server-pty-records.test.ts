// What the server tells the pty records (#981): each start of the pool and each captured session, with how it ended.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AccountError } from '../src/account-env.js';
import { localActivityId } from '../src/activities.js';
import { runners } from '../src/agents/registry.js';
import { createPtyRecords, PTY_RECORDS_FILE, type PtyRecord } from '../src/health/pty-records.js';
import type { Machine } from '../src/machine.js';
import { initialState } from '../src/orchestrator.js';
import { createPtyPool, type StartPty } from '../src/ptys.js';
import { createServer } from '../src/server.js';
import { createPtyRecorder } from '../src/server-pty-records.js';
import type { Activity, OpenResult, State, Worker } from '../src/types.js';
import { FAKE_PID, fakeLog, fakeMachine, fakePtys, fakeSpawn, type FakeSpawnOptions, type FakeWorker, LAUNCH, tempHive, WORKSPACE, withToplevel } from './fakes.js';
import { send, settingsBody } from './review-server.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

const NOW = 1_800_000_000_000;
const TASK: Activity = { id: 'a', kind: 'task', workspace: 'w', worktree: '/repo/.hive/worktrees/hive-1', branch: 'hive/1-x' };
const worker = (runId: string, over: Partial<Worker> = {}): Worker => ({ id: `w-${runId}`, runId, activityId: 'a', status: 'working', ...over });
const SPEC: StartPty['spec'] = { ptyId: 'R', slug: 'hive-1', workspace: 'w', cwd: '/repo' };

async function rig(t: TestContext, over: Partial<State> = {}, options: FakeSpawnOptions = {}) {
  const records = createPtyRecords({ home: await tempDir(t, 'records-'), log: fakeLog().log, now: () => NOW });
  const { spawn, workers } = fakeSpawn(options);
  const state: State = { ...initialState(0), activities: [TASK], workers: [worker('R')], ...over };
  const recorder = createPtyRecorder({ records, ptys: { pid: () => 42, startedAt: () => NOW - 5 }, state: () => state });
  const pool = recorder.pool(createPtyPool());
  const machineOn = (id: string): Machine => ({ ...fakeMachine({ pty: { spawn: (spec, handlers) => spawn({ ...LAUNCH, ptyId: spec.ptyId }, handlers) } }), id });
  const start = (ptyId: string, machine = 'local'): void =>
    pool.start({ ptyId, spec: { ...SPEC, ptyId }, machine: machineOn(machine), onExit: () => undefined, onError: () => undefined, onSpawnFailed: () => undefined });
  return { records, recorder, pool, workers, start, state };
}
const settled = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
const exit = (workers: FakeWorker[], i: number): void => workers[i].handlers.onExit();

test('a run is recorded with its activity, role and branch, and the local pid with its spawn\'s time; a distro\'s has no pid (#981)', async (t) => {
  const { records, workers, start } = await rig(t, { workers: [worker('R'), worker('D')] });
  start('R');
  start('D', 'wsl:X');
  await settled();
  exit(workers, 0);
  exit(workers, 1);
  const owner = { activityId: 'a', role: 'session', branch: 'hive/1-x', exitedAt: NOW };
  assert.deepEqual(records.ended('local'), [{ id: 'R', machine: 'local', startedAt: NOW - 5, pid: 42, ...owner }]);
  assert.deepEqual(records.ended('wsl:X'), [{ id: 'D', machine: 'wsl:X', startedAt: NOW, ...owner }]);
});

test('with no worktree of its own there is no branch, and a pty no activity holds has neither role nor activity (#981)', async (t) => {
  for (const activity of [{ ...TASK, worktree: undefined }, { ...TASK, worktreeGone: true as const }, { ...TASK, local: true as const }]) {
    const { records, workers, start } = await rig(t, { activities: [activity] });
    start('R');
    exit(workers, 0);
    assert.equal(records.ended('local')[0].branch, undefined);
  }
  const { records, workers, start } = await rig(t, { workers: [] });
  start('R');
  exit(workers, 0);
  assert.deepEqual(records.ended('local'), [{ id: 'R', machine: 'local', startedAt: NOW, exitedAt: NOW }]);
});

test('a task\'s first session gets its branch once its SessionStart wrote the worktree; a terminal opened before it does not (#981)', async (t) => {
  const { worktree: _worktree, branch: _branch, ...fresh } = TASK;
  const terminals = [{ terminalId: 'T', activityId: 'a', startedAt: '', cwd: '' }];
  const { records, recorder, workers, start, state } = await rig(t, { activities: [fresh], terminals });
  start('R');
  start('T');
  recorder.sync(state);
  recorder.sync({ ...state, activities: [TASK] });
  recorder.sync({ ...state, activities: [] }); // deleted: the record keeps what it learned
  exit(workers, 0);
  exit(workers, 1);
  assert.deepEqual(records.ended('local').map(({ id, branch }) => [id, branch]), [['R', 'hive/1-x'], ['T', undefined]]);
});

test('a resumed capture that moves to the task\'s activity is recorded as its, with the branch (#981)', async (t) => {
  const local: Activity = { id: 'local:w', kind: 'local', workspace: 'w' };
  const captured = worker('C', { activityId: local.id, terminalId: 'T' });
  const { records, recorder, state } = await rig(t, { activities: [local, TASK], workers: [captured] });
  recorder.captured('C', 'T');
  recorder.sync({ ...state, activities: [local, { ...TASK }], workers: [{ ...captured, activityId: 'a' }] }); // as its SessionStart leaves it
  recorder.sync({ ...state, workers: [] });
  assert.deepEqual(records.ended('local').map(({ activityId, branch }) => [activityId, branch]), [['a', 'hive/1-x']]);
});

test('a kept session in the main repo gets no branch: the worktree is not where it runs (#981)', async (t) => {
  const kept = { id: 's', startedAt: '', lastUsedAt: '', stages: [], agent: 'claude' as const, repo: true as const };
  const over = { workers: [worker('R', { freeSession: true, sessionId: 's' })], activityRecords: [{ id: 'old', taskIds: [], sessions: [kept] }] };
  const { records, recorder, workers, start, state } = await rig(t, over);
  start('R');
  recorder.sync(state);
  exit(workers, 0);
  assert.deepEqual(records.ended('local').map(({ activityId, branch }) => [activityId, branch]), [['a', undefined]]);
});

test('a pty that never existed leaves no record (#981)', async (t) => {
  const home = await tempDir(t, 'records-');
  const records = createPtyRecords({ home, log: fakeLog().log, now: () => NOW });
  const recorder = createPtyRecorder({ records, ptys: { pid: () => undefined, startedAt: () => undefined }, state: () => undefined });
  const { spawn } = fakeSpawn({ startError: 'no' });
  const failing = fakeMachine({ pty: { spawn: (spec, handlers) => spawn({ ...LAUNCH, ptyId: spec.ptyId }, handlers) } });
  const throwing = fakeMachine({ pty: { spawn: () => { throw new Error('no machine'); } } });
  const pool = recorder.pool(createPtyPool());
  const o = { ptyId: 'R', spec: SPEC, onExit: () => undefined, onError: () => undefined, onSpawnFailed: () => undefined };
  pool.start({ ...o, machine: failing });
  assert.throws(() => pool.start({ ...o, machine: throwing }), { message: 'no machine' });
  await settled();
  await records.flush();
  assert.deepEqual(JSON.parse(await readFile(join(home, PTY_RECORDS_FILE), 'utf8')), { records: [] });
});

test('a captured session ends when its worker leaves the state, and with its terminal\'s pty (#981)', async (t) => {
  const { records, recorder, workers, start, state } = await rig(t, { workers: [worker('C1', { terminalId: 'T' }), worker('C2', { terminalId: 'T' })] });
  start('T');
  recorder.captured('C1', 'T');
  recorder.captured('C2', 'T');
  recorder.sync(state);
  assert.deepEqual(records.ended('local'), []);
  recorder.sync({ ...state, workers: state.workers.filter(({ runId }) => runId !== 'C1') });
  assert.deepEqual(records.ended('local'), [{ id: 'C1', machine: 'local', activityId: 'a', role: 'session', branch: 'hive/1-x', startedAt: NOW, exitedAt: NOW }]);
  exit(workers, 0);
  assert.deepEqual(records.ended('local').map(({ id }) => id).sort(), ['C1', 'C2', 'T']);
});

const LOCAL = localActivityId(WORKSPACE);
const PROBE = 'probe-secret';

test('a quit leaves every exit in the file, a capture\'s three ways to end included, and the file holds no environment and no path (#981)', async (t) => {
  process.env.PROBE_TOKEN = PROBE;
  t.after(() => { delete process.env.PROBE_TOKEN; });
  const { home, repo } = await tempHive(t);
  const { spawnPty, ptys } = fakePtys();
  const server = createServer({
    secret: SECRET, home, log: fakeLog().log, exec: withToplevel(async () => ({ stdout: '' })),
    spawnPty: (file, args, options) => {
      const pty = spawnPty(file, args, options);
      return { ...pty, kill: () => ptys.at(-1)?.exit() }; // it ends as it is killed
    },
  });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  assert.equal((await send(base, 'POST', '/settings', settingsBody(repo))).status, 200);
  const { ptyId = '' } = (await (await send(base, 'POST', `/activities/${encodeURIComponent(LOCAL)}/shell`)).json()) as OpenResult;
  const register = async (): Promise<string> =>
    (await (await hiveFetch(`${base}/hooks/terminals/${ptyId}/session`, { method: 'POST', body: new URLSearchParams({ agent: 'claude' }) })).text()).split('\n')[0];
  const reported = await register();
  assert.equal((await hiveFetch(`${base}/hooks/exit`, { method: 'POST', headers: { 'x-hive-pty': reported } })).status, 200);
  const refusal = t.mock.method(runners.claude, 'accountEnv', async () => { throw new AccountError('claude', 'missing'); });
  assert.equal(await register(), 'refused');
  refusal.mock.restore();
  const left = await register(); // still running at the quit
  await server.close();
  const text = await readFile(join(home, PTY_RECORDS_FILE), 'utf8');
  const { records } = JSON.parse(text) as { records: PtyRecord[] };
  assert.deepEqual(records.map(({ machine, role, activityId, pid }) => [machine, role, activityId, pid]), [
    ['local', 'terminal', LOCAL, FAKE_PID], ['local', 'session', LOCAL, undefined], ['local', 'session', LOCAL, undefined], ['local', 'session', LOCAL, undefined],
  ]);
  assert.deepEqual([records[0].id, records[1].id, records[3].id], [ptyId, reported, left]);
  assert.ok(records.every(({ exitedAt }) => exitedAt !== undefined), text);
  for (const secret of [PROBE, 'PROBE_TOKEN', JSON.stringify(home).slice(1, -1), JSON.stringify(repo).slice(1, -1)]) assert.ok(!text.includes(secret), secret);
});

test('a command\'s pty is recorded with its role (#981)', async (t) => {
  const { records, workers, start } = await rig(t, { workers: [], terminals: [{ terminalId: 'C', activityId: 'a', startedAt: '', cwd: '', command: 'dev' }] });
  start('C');
  exit(workers, 0);
  assert.equal(records.ended('local')[0].role, 'command');
});
