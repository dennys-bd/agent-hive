import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';
import { activityOf, localActivityId } from '../src/activities.js';
import { initialState } from '../src/orchestrator.js';
import { MachineError } from '../src/machine.js';
import { pluginRenderPath } from '../src/plugin-render.js';
import { findPosixShell } from '../src/posix-shell.js';
import { createServer, type HiveServer } from '../src/server.js';
import { registerSessionRoutes } from '../src/server-sessions.js';
import { runSessionId } from '../src/record-kit.js';
import { tempDir } from './temp-dir.js';
import type { Command, Exec, SettingsBody, Stage } from '../src/types.js';
import { APPROVAL_MINUTES_DEFAULT, DELETE_ACTIVITY_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIGNALS_DEFAULTS, SPAWN_FAILED } from '../src/types.js';
import type { IsStopped } from '../src/wsl/stopped.js';
import { fakeMachine, fakeWsl, statsOf, wslMachines } from './fake-machine.js';
import { AUTH, bodyFlows, fakeSourceFactory, fakeSpawn, type FakeWorker, GITHUB_ENTRY, SOURCE, STAGES, tempHive, withToplevel, WORKSPACE, workspacesAt, writeTranscript } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { withKeptRecord, workId } from './fixtures/work.js';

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

// facts: what a test changes while the Hive runs. hasShell: the local machine's Git for Windows; down: why X does not answer; wait: what a
// wait for X ends with, from the save on (#1314)
interface Facts { hasShell: boolean; down?: string; wait?: Promise<void> }
interface Started { base: string; server: HiveServer; onHost: FakeWorker[]; onX: FakeWorker[]; facts: Facts; xCalls: string[]; hostGit: string[][]; xGit: string[][]; waits: string[] }
interface StartOptions { machine?: 'local' | 'wsl:X'; cap?: number; hasShell?: boolean; isStopped?: IsStopped; wait?: Promise<void>; stage?: Stage }

// Every command answers nothing but claude's login and HEAD's commit; hostGit: each git the local machine ran; xCalls: each command and stat that reached X
async function start(t: TestContext, { machine = 'local', cap = 0, hasShell = true, isStopped = async () => false, wait, stage }: StartOptions = {}): Promise<Started> {
  const { home, repo } = await tempHive(t, cap);
  const [host, xSpawn] = [fakeSpawn(), fakeSpawn()];
  const facts: Facts = { hasShell };
  const xCalls: string[] = [];
  const exec: Exec = async (file, args) => ({ stdout: file === 'claude' ? '{"loggedIn": true}' : args.includes('rev-parse') && args.includes('HEAD') ? `${'a'.repeat(40)}\n` : '' });
  const hostGit: string[][] = [];
  const execOnHost: Exec = async (file, args, opts) => { if (file === 'git') hostGit.push([...args]); return exec(file, args, opts); };
  const stat = async (): Promise<ReturnType<typeof statsOf>> => {
    xCalls.push('stat');
    if (facts.down !== undefined) throw new MachineError(`machine wsl:X is unavailable: ${facts.down}`, { code: MachineError.UNAVAILABLE, reason: facts.down });
    return statsOf('folder');
  };
  const xGit: string[][] = [];
  const waits: string[] = [];
  const execOnX: Exec = async (file, args, opts) => { xCalls.push(file); if (file === 'git') xGit.push([...args]); return exec(file, args, opts); };
  const local = fakeMachine({
    exec: execOnHost, launch: host.spawn, home, findShell: () => (facts.hasShell ? findPosixShell() : undefined),
    pluginDir: (name) => pluginRenderPath(home, name), // the rendered folder: a codex launch reads its agents
  });
  const disk = { stat, appendFile: async (): Promise<void> => undefined }; // .git/info/exclude is written before the first git of a worktree
  const x = { ...fakeWsl('X', { exec: execOnX, launch: xSpawn.spawn, home, fs: disk }), whenReady: async () => { waits.push('X'); await facts.wait; } };
  const machines = wslMachines(local, { X: x });
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: host.spawn, exec: withToplevel(exec), machines, isStopped });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  const workspace = { ...workspacesAt(repo)[0], machine, ...(machine === 'local' ? {} : { path: '/home/u/site' }) };
  const flow = stage === undefined ? {} : { flows: bodyFlows([stage]), commands: [FRONT] };
  assert.equal((await postJson(`${base}/settings`, { ...BODY, ...flow, workspaces: [workspace] })).status, 200);
  waits.length = 0; // the save's own
  facts.wait = wait;
  await server.poll();
  if (cap > 0) {
    const green = server.dispatch({ type: 'setSignal', signal: 'green' }); // a new Hive picks up no task until it is green
    if (wait === undefined) await green; // the start it sets off is what waits
  }
  return { base, server, onHost: host.workers, onX: xSpawn.workers, facts, xCalls, hostGit, xGit, waits };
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
  assert.deepEqual([xCalls.filter((call) => call === 'stat' || call === 'git'), activityOf(server.getState()!, TASK)], [[], undefined]);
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

const TERMINAL_NEEDS_GIT = { ...NEEDS_GIT, error: 'the local terminal needs Git for Windows: https://gitforwindows.org' };
const LOCAL = localActivityId(WORKSPACE);
const TASK_SESSION = '01a12d45-1dff-7000-8000-0000000000bb';
const LOCAL_SESSION = '01a12d45-1dff-7000-8000-0000000000cc';
const activityUrl = (base: string, id: string, rest: string): string => `${base}/activities/${encodeURIComponent(id)}/${rest}`;

// The activity's live codex session, recorded under `id` and ended. Codex keeps no transcript per folder (#931), so a reopen looks for none
async function endSession(server: HiveServer, activityId: string, id: string): Promise<void> {
  const worker = server.getState()?.workers.find((w) => w.activityId === activityId && w.status !== 'empty');
  assert.ok(worker?.runId !== undefined, 'the codex session is live'); // a launch that failed still answered 200
  const cwd = server.getState()?.activities.find((a) => a.id === activityId)?.worktree; // the reducer keeps a task's worktree from the hook's cwd
  await server.dispatch({ type: 'hook', ptyId: worker.runId, gitlabHosts: [], payload: { hook_event_name: 'SessionStart', session_id: id, source: 'startup', ...(cwd === undefined ? {} : { cwd }) } });
  await server.dispatch({ type: 'exit', ptyId: worker.runId });
}

test('a first open with no Git for Windows is refused before the activity and its worktree exist (#1320)', async (t) => {
  const { base, server, onHost } = await start(t, { hasShell: false });
  assert.deepEqual(await answerOf(postJson(`${base}/tasks/${TASK}/open`, { kind: 'terminal' })), [409, TERMINAL_NEEDS_GIT]);
  assert.deepEqual(await answerOf(postJson(`${base}/tasks/${TASK}/open`, { kind: 'claude' })), [409, NEEDS_GIT]);
  assert.deepEqual([onHost.length, server.getState()?.terminals, activityOf(server.getState()!, TASK)], [0, [], undefined]);
});

test('once Git for Windows is gone every route that opens a run answers the line: a terminal\'s names the local terminal, the others the workspace; nothing runs (#1320)', async (t) => {
  const { base, server, onHost, facts } = await start(t);
  const open = (kind: string): Promise<Response> => postJson(`${base}/tasks/${TASK}/open`, { kind });
  assert.equal((await open('codex')).status, 200);
  const taskActivity = workId(server.getState()!, TASK);
  await endSession(server, taskActivity, TASK_SESSION);
  assert.equal((await postJson(activityUrl(base, LOCAL, 'sessions'), { kind: 'codex' })).status, 200);
  await endSession(server, LOCAL, LOCAL_SESSION);
  assert.equal((await postJson(activityUrl(base, LOCAL, 'shell'))).status, 200);
  const terminalId = server.getState()?.terminals[0]?.terminalId ?? '';
  assert.equal((await postJson(`${base}/ptys/${terminalId}/stop`)).status, 200);
  await waitFor(() => server.getState()?.terminals[0]?.asleep === true);
  onHost.at(-1)?.handlers.onExit(); // the pty's exit after the kill: a wake before it is another refusal

  facts.hasShell = false;
  const [runs, terminals] = [onHost.length, server.getState()?.terminals];
  const asked: [string, () => Promise<Response>, unknown][] = [
    ['open terminal', () => open('terminal'), TERMINAL_NEEDS_GIT],
    ['local shell', () => postJson(activityUrl(base, LOCAL, 'shell')), TERMINAL_NEEDS_GIT],
    ['task shell', () => postJson(activityUrl(base, taskActivity, 'shell')), TERMINAL_NEEDS_GIT],
    ['wake', () => postJson(`${base}/terminals/${terminalId}/wake`), TERMINAL_NEEDS_GIT],
    ['open session', () => open('claude'), NEEDS_GIT],
    ['run command', () => postJson(activityUrl(base, taskActivity, 'run'), { command: FRONT.name }), NEEDS_GIT],
    ['new local session', () => postJson(activityUrl(base, LOCAL, 'sessions'), { kind: 'claude' }), NEEDS_GIT],
    ['reopened local session', () => postJson(activityUrl(base, LOCAL, `sessions/${LOCAL_SESSION}/open`)), NEEDS_GIT],
    ['reopened task session', () => postJson(activityUrl(base, taskActivity, `sessions/${TASK_SESSION}/open`)), NEEDS_GIT],
    ['copied session', () => postJson(activityUrl(base, LOCAL, `sessions/${LOCAL_SESSION}/copy`), { to: { activityId: taskActivity }, notice: false }), NEEDS_GIT],
  ];
  for (const [why, ask, body] of asked) assert.deepEqual(await answerOf(ask()), [409, body], why);
  assert.deepEqual([onHost.length, server.getState()?.terminals], [runs, terminals]);
});

test('a distro\'s terminal opens on a Windows without Git for Windows; on a distro with an old Node its line names the workspace (#1320)', async (t) => {
  const { base, onHost, onX, facts } = await start(t, { machine: 'wsl:X', hasShell: false });
  assert.equal((await postJson(activityUrl(base, LOCAL, 'shell'))).status, 200);
  assert.deepEqual([onHost.length, onX.length], [0, 1]);
  facts.down = 'node_old';
  assert.deepEqual(await answerOf(postJson(`${base}/tasks/${TASK}/open`, { kind: 'terminal' })),
    [409, { error: 'Node is older than 24 in X, where hive runs', code: 'machine_unavailable', machine: 'wsl:X', reason: 'node_old' }]);
});

// #586: a run's transcript goes to a temp dir, never under the real ~/.claude
async function claudeDir(t: TestContext): Promise<void> {
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = await tempDir(t, 'claude-');
  t.after(() => { if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous; });
}

test('a session kept from a deleted activity asks its workspace\'s machine: a distro\'s reopens on a Windows without Git for Windows (#1320)', async (t) => {
  const session = { id: TASK_SESSION, startedAt: '2026-12-25T10:00:00.000Z', lastUsedAt: '2026-12-25T10:00:00.000Z', stages: [], agent: 'claude' as const, repo: true as const };
  const item = { itemId: TASK, id: '1', title: 'one', body: '', url: '' };
  const task = { item, stage: STAGES[0].name, boardColumn: '', auto: false, workspace: WORKSPACE };
  const state = withKeptRecord({ ...initialState(0), workspaces: [WORKSPACE], tasks: [task] }, TASK, 'gone', { sessions: [session] });
  const workspace = { ...workspacesAt('/home/u/site')[0], machine: 'wsl:X' as const };
  const [local, x] = [fakeMachine({ findShell: () => undefined }), fakeWsl('X', { fs: { stat: async () => statsOf('file') } })]; // its transcript is there: a host path would not be X's on Windows
  const events: unknown[] = [];
  const app = express();
  registerSessionRoutes(app, {
    requireLive: () => ({ state, runtime: { config: { comb: { workspaces: [workspace], sources: [], commands: [] } } } }), language: () => 'en',
    machineFor: ({ machine }: { machine?: string }) => (machine === 'wsl:X' ? x : local), dispatch: async (event: unknown) => { events.push(event); return []; },
  } as unknown as Parameters<typeof registerSessionRoutes>[1]);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = activityUrl(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'gone', `sessions/${TASK_SESSION}/open`);
  assert.deepEqual(await answerOf(fetch(url, { method: 'POST' })), [200, { ok: true }]);
  assert.deepEqual(events, [{ type: 'openSession', activityId: 'gone', continueId: TASK_SESSION }]);
});

test('a restart with no Git for Windows is refused before any git touches the worktree (#1320)', async (t) => {
  await claudeDir(t);
  const { base, server, onHost, facts, hostGit } = await start(t, { cap: 1 });
  await waitFor(() => activityOf(server.getState()!, TASK)?.stageStart !== undefined && onHost.length === 1);
  const id = workId(server.getState()!, TASK);
  const run = server.getState()!.workers.find((w) => w.activityId === id);
  await writeTranscript(onHost[0].launch.cwd, runSessionId(server.getState()!, run!)!); // #586: without one the exit forgets the session
  onHost[0].handlers.onExit();
  await waitFor(() => server.getState()!.workers.every((w) => w.activityId !== id || w.status === 'empty'));
  facts.hasShell = false;
  hostGit.length = 0;
  assert.deepEqual(await answerOf(hiveFetch(activityUrl(base, id, 'restart'))), [409, NEEDS_GIT]);
  assert.deepEqual(await answerOf(postJson(activityUrl(base, id, 'restart'))), [409, NEEDS_GIT]);
  assert.deepEqual([hostGit.filter((args) => args.includes('reset') || args.includes('clean')), activityOf(server.getState()!, TASK)?.deleting, onHost.length], [[], undefined, 1]);
});

const makesWorktree = (args: string[]): boolean => args.includes('worktree');
// A wait the test ends
function held(): { wait: Promise<void>; end(): void } {
  let end = (): void => undefined;
  const wait = new Promise<void>((resolve) => { end = resolve; });
  return { wait, end: () => end() };
}

test('an automatic start waits for its distro, and one stopped meanwhile makes no worktree (#1314)', async (t) => {
  const { wait, end } = held();
  const { server, xGit, onX, waits } = await start(t, { machine: 'wsl:X', cap: 1, wait });
  await waitFor(() => waits.length > 0);
  const ptyId = server.getState()?.workers[0]?.runId;
  assert.ok(ptyId);
  xGit.length = 0;
  await server.dispatch({ type: 'stop', ptyId });
  end();
  await sleep(100); // what a run that went on would take to reach its git
  assert.deepEqual([xGit.filter(makesWorktree), onX.length], [[], 0]);
});

const COMMANDS: Stage = { name: 'fila', from: { [SOURCE]: ['Ready'] }, action: 'commands', commands: ['front'], stopOnFailure: true, onMissing: 'fail' };

test('a commands stage waits for its distro before its git (#1314)', async (t) => {
  const { wait, end } = held();
  const { xGit, waits } = await start(t, { machine: 'wsl:X', cap: 1, wait, stage: COMMANDS });
  await waitFor(() => waits.length > 0);
  assert.deepEqual(xGit.filter(makesWorktree), []);
  end();
  await waitFor(() => xGit.some(makesWorktree));
});

test('a commands stage stopped while it waits leaves the worktree, or a local task\'s own checkout, alone (#1314)', async (t) => {
  for (const local of [false, true]) {
    const { wait, end } = held();
    const { server, xGit, waits } = await start(t, { machine: 'wsl:X', wait, stage: COMMANDS });
    const started = server.dispatch({ type: 'start', itemId: TASK, base: null, local }); // not the route, whose own check would wait first
    await waitFor(() => activityOf(server.getState()!, TASK)?.commands !== undefined && waits.length > 0);
    const activity = activityOf(server.getState()!, TASK)!;
    assert.equal(activity.local === true, local);
    xGit.length = 0;
    await server.dispatch({ type: 'stop', ptyId: activity.commands!.ptyId });
    end();
    await started;
    await sleep(100); // what a run that went on would take to reach its git
    assert.deepEqual(xGit, [], `local: ${local}`);
  }
});

test('a Quit while a start waits for its distro is no failure: the task is left for the next boot to resume (#1314, #283)', async (t) => {
  for (const stage of [undefined, COMMANDS]) {
    let close = (): void => undefined;
    const wait = new Promise<void>((_resolve, reject) => { close = () => reject(new MachineError('machine wsl:X is unavailable: closed', { code: MachineError.UNAVAILABLE, reason: 'closed' })); });
    const { server, waits } = await start(t, { machine: 'wsl:X', cap: 1, wait, stage });
    await waitFor(() => waits.length > 0);
    const closed = server.close();
    close(); // as the store's close() ends every wait, before anything else of the Quit
    await closed;
    const activity = activityOf(server.getState()!, TASK);
    assert.ok(activity);
    assert.deepEqual([activity.error, activity.stopped], [undefined, undefined], stage?.name ?? 'an agent stage');
  }
});
