import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { activityOf } from '../src/activities.js';
import { MachineError } from '../src/machine.js';
import { pluginRenderPath } from '../src/plugin-render.js';
import { findPosixShell } from '../src/posix-shell.js';
import { createServer, type HiveServer } from '../src/server.js';
import type { Command, Exec, SettingsBody } from '../src/types.js';
import { APPROVAL_MINUTES_DEFAULT, DELETE_ACTIVITY_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIGNALS_DEFAULTS, SPAWN_FAILED } from '../src/types.js';
import type { IsStopped } from '../src/wsl/stopped.js';
import { fakeMachine, fakeWsl, statsOf, wslMachines } from './fake-machine.js';
import { AUTH, bodyFlows, fakeSourceFactory, fakeSpawn, type FakeWorker, GITHUB_ENTRY, STAGES, tempHive, withToplevel, workspacesAt } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';

// #1320, end to end: a machine that cannot run is refused with one line before anything is dispatched. One workspace, `hive`, on the local
// machine or on the distro X; the source lists one task.
const TASK = 'board:I1';
const FRONT: Command = { name: 'front', impls: [{ workspace: null, command: 'pnpm dev' }], menu: true, env: {} };
const BODY: Omit<SettingsBody, 'workspaces'> = {
  prefix: 'HIVE', auth: AUTH, sources: [GITHUB_ENTRY], flows: bodyFlows(STAGES),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} }, commands: [FRONT], commandSemaphores: [],
};
const NEEDS_GIT = { error: 'hive needs Git for Windows: https://gitforwindows.org', code: 'machine_needs', machine: 'local' };

const postJson = (url: string, body?: unknown): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body ?? {}) });
const answerOf = async (res: Promise<Response>): Promise<[number, unknown]> => {
  const got = await res;
  return [got.status, await got.json()];
};

// facts: what a test changes while the Hive runs. hasShell: the local machine's Git for Windows; down: why X does not answer
interface Facts { hasShell: boolean; down?: string }
interface Started { base: string; server: HiveServer; onHost: FakeWorker[]; onX: FakeWorker[]; facts: Facts; xCalls: string[] }
interface StartOptions { machine?: 'local' | 'wsl:X'; cap?: number; hasShell?: boolean; isStopped?: IsStopped }

// Every command answers nothing but claude's login; xCalls: each command and stat that reached X
async function start(t: TestContext, { machine = 'local', cap = 0, hasShell = true, isStopped = async () => false }: StartOptions = {}): Promise<Started> {
  const { home, repo } = await tempHive(t, cap);
  const [host, x] = [fakeSpawn(), fakeSpawn()];
  const facts: Facts = { hasShell };
  const xCalls: string[] = [];
  const exec: Exec = async (file) => ({ stdout: file === 'claude' ? '{"loggedIn": true}' : '' });
  const stat = async (): Promise<ReturnType<typeof statsOf>> => {
    xCalls.push('stat');
    if (facts.down !== undefined) throw new MachineError(`machine wsl:X is unavailable: ${facts.down}`, { code: MachineError.UNAVAILABLE, reason: facts.down });
    return statsOf('folder');
  };
  const execOnX: Exec = async (file, args, opts) => { xCalls.push(file); return exec(file, args, opts); };
  const local = fakeMachine({
    exec, launch: host.spawn, home, findShell: () => (facts.hasShell ? findPosixShell() : undefined),
    pluginDir: (name) => pluginRenderPath(home, name), // the rendered folder: a codex launch reads its agents
  });
  const machines = wslMachines(local, { X: fakeWsl('X', { exec: execOnX, launch: x.spawn, home, fs: { stat } }) });
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: host.spawn, exec: withToplevel(exec), machines, isStopped });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  const workspace = { ...workspacesAt(repo)[0], machine, ...(machine === 'local' ? {} : { path: '/home/u/site' }) };
  assert.equal((await postJson(`${base}/settings`, { ...BODY, workspaces: [workspace] })).status, 200);
  await server.poll();
  if (cap > 0) await server.dispatch({ type: 'setSignal', signal: 'green' }); // a new Hive picks up no task until it is green
  return { base, server, onHost: host.workers, onX: x.workers, facts, xCalls };
}

const bases = (base: string): Promise<Response> => hiveFetch(`${base}/tasks/${TASK}/bases`);
const startTask = (base: string): Promise<Response> => postJson(`${base}/tasks/${TASK}/start`, { base: null });

test('with no Git for Windows the dialog\'s branches and the start of a local workspace answer 409 with the line, and dispatch nothing (#1320)', async (t) => {
  const { base, server, onHost } = await start(t, { hasShell: false });
  assert.deepEqual(await answerOf(bases(base)), [409, NEEDS_GIT]);
  assert.deepEqual(await answerOf(startTask(base)), [409, NEEDS_GIT]);
  assert.deepEqual([onHost.length, activityOf(server.getState()!, TASK)], [0, undefined]);
});

test('a distro without Node 24 answers its line to both (#1320)', async (t) => {
  const { base, server, facts } = await start(t, { machine: 'wsl:X' });
  const LINES = { node_missing: 'Node 24 or later is missing in X, where hive runs', node_old: 'Node is older than 24 in X, where hive runs' };
  for (const [reason, error] of Object.entries(LINES)) {
    facts.down = reason;
    const refused = [409, { error, code: 'machine_unavailable', machine: 'wsl:X', reason }];
    assert.deepEqual(await answerOf(bases(base)), refused, reason);
    assert.deepEqual(await answerOf(startTask(base)), refused, reason);
  }
  assert.equal(activityOf(server.getState()!, TASK), undefined);
});

test('a stopped distro answers its line to both, before the stat that would wake it (#1320)', async (t) => {
  const { base, server, xCalls } = await start(t, { machine: 'wsl:X', isStopped: async (id) => id === 'wsl:X' });
  xCalls.length = 0;
  const refused = [409, { error: 'X, where hive runs, is stopped: run wsl -d X on Windows', code: 'machine_unavailable', machine: 'wsl:X', reason: 'stopped' }];
  assert.deepEqual(await answerOf(bases(base)), refused);
  assert.deepEqual(await answerOf(startTask(base)), refused);
  assert.deepEqual([xCalls.includes('stat'), activityOf(server.getState()!, TASK)], [false, undefined]);
});

test('a distro\'s workspace starts on a Windows without Git for Windows (#1320)', async (t) => {
  const { base, server } = await start(t, { machine: 'wsl:X', hasShell: false });
  assert.equal((await bases(base)).status, 200);
  assert.deepEqual(await answerOf(startTask(base)), [200, { ok: true }]);
  assert.ok(activityOf(server.getState()!, TASK), 'the start was dispatched');
});

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i += 1) await sleep(5);
  assert.ok(check(), 'condition not met in time');
}

test('an automatic start with no Git for Windows fails with the line on the activity, and makes no worktree (#1320)', async (t) => {
  const { server, onHost } = await start(t, { cap: 1, hasShell: false });
  await waitFor(() => activityOf(server.getState()!, TASK)?.error !== undefined);
  const activity = activityOf(server.getState()!, TASK);
  assert.deepEqual([activity?.error, activity?.worktree, onHost.length], [`${SPAWN_FAILED}${NEEDS_GIT.error}`, undefined, 0]);
});

test('an automatic start never asks whether its distro is stopped: it wakes it (#1320)', async (t) => {
  const asked: string[] = [];
  const { server, onX } = await start(t, { machine: 'wsl:X', cap: 1, isStopped: async (id) => { asked.push(id); return true; } });
  // past the machine's check, whichever way the fake disk lets the spawn end
  await waitFor(() => onX.length > 0 || activityOf(server.getState()!, TASK)?.error !== undefined);
  assert.deepEqual(asked, []);
});
