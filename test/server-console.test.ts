import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { localActivityId } from '../src/activities.js';
import type { CommandRun } from '../src/command-runs.js';
import { type ChannelView, timeoutLine } from '../src/console.js';
import { createServer, type HiveServer } from '../src/server.js';
import type { Exec, OpenResult, Command, SettingsBody } from '../src/types.js';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../src/types.js';
import { bodyFlows, AUTH, GITHUB_ENTRY, WORKSPACE, STAGES, fakeSourceFactory, fakePtys, type FakePty, tempHive, withToplevel } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { workPath } from './fixtures/work.js';

// The console end to end (#353): no launchPty is injected, so every terminal runs in the server's own pty host over a fake pty, and a run
// command's output reaches its channel the way it does in the daemon.
const TEST: Command = { name: 'test', impls: [{ workspace: WORKSPACE, command: 'pnpm test' }], menu: true, env: {} };

const TASK = 'board:I1'; // the fake board's task, #1
const CHANNEL = 'command:hive:test';
const BODY: Omit<SettingsBody, 'workspaces' | 'commands'> = {
  prefix: 'HIVE', logLevel: 'debug', auth: AUTH, sources: [GITHUB_ENTRY], flows: bodyFlows(STAGES),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true, defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, commandSemaphores: [], trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} },
};
const noGit: Exec = async () => ({ stdout: '' }); // the worktree step's git answers nothing: the task still gets its path
const HEADER = /^── #1 · \d\d:\d\d:\d\d ──\r\n$/;
const SETUP = { id: 'setup', kind: 'setup', label: 'Setup worktree', status: 'done' }; // start()'s first open prepared the worktree (#576)

const postJson = (url: string, body?: unknown): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body ?? {}) });
const getJson = async (url: string): Promise<[number, unknown]> => {
  const res = await hiveFetch(url);
  return [res.status, await res.json()];
};
const channelUrl = (base: string, id: string): string => `${base}/console/${encodeURIComponent(id)}`;

// A Hive whose one workspace runs `commands` (TEST unless given), with the task's worktree made by a plain terminal (ptys[0])
async function start(t: TestContext, ...commands: Command[]): Promise<{ base: string; ptys: FakePty[]; server: HiveServer; home: string }> {
  const { home, repo } = await tempHive(t);
  const { spawnPty, ptys } = fakePtys();
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, spawnPty, exec: withToplevel(noGit) });
  const port = await server.listen(0);
  t.after(async () => {
    for (const pty of ptys) pty.exit(); // a fake pty's kill exits nothing, and close() awaits every run's exit
    await server.close();
  });
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await postJson(`${base}/settings`, { ...BODY, workspaces: [{ name: WORKSPACE, path: repo, env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' }], commands: commands.length === 0 ? [TEST] : commands })).status, 200);
  await server.poll();
  assert.equal((await postJson(`${base}/tasks/${TASK}/open`, { kind: 'terminal' })).status, 200);
  return { base, ptys, server, home };
}

test('GET /console is 409 before a setup; once configured it lists no channel, a plain terminal feeds none, and an unknown channel is a 404 (#353)', async (t) => {
  const { home } = await tempHive(t);
  const bare = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory });
  const port = await bare.listen(0);
  t.after(() => bare.close());
  assert.equal((await hiveFetch(`http://127.0.0.1:${port}/console`)).status, 409);
  assert.equal((await hiveFetch(`http://127.0.0.1:${port}/command-runs`)).status, 409);
  const { base, ptys } = await start(t);
  ptys[0].emit('a plain terminal prints\r\n');
  assert.deepEqual(await getJson(`${base}/console`), [200, [SETUP]], 'a plain terminal feeds no channel');
  assert.deepEqual(await getJson(channelUrl(base, 'command:hive:nope')), [404, { error: 'canal desconhecido' }]);
});

test('a run command\'s pty feeds its channel: live with its header while it runs, then in the history, header first, once the pty exits (#353)', async (t) => {
  const { base, ptys, server } = await start(t);
  const run = (await (await postJson(`${base}${workPath(server, TASK)}/run`, { command: 'test' })).json()) as OpenResult;
  const pty = ptys[1];
  pty.emit('ok 1\r\n');
  assert.deepEqual(await getJson(`${base}/console`), [200, [{ id: CHANNEL, kind: 'command', label: 'hive · test', status: 'running' }, SETUP]]);
  const [, live] = (await getJson(channelUrl(base, CHANNEL))) as [number, ChannelView];
  assert.deepEqual([live.history, live.live.map((r) => r.ptyId)], ['', [run.ptyId]]);
  assert.match(live.live[0].header, HEADER);
  pty.exit();
  const [, ended] = (await getJson(channelUrl(base, CHANNEL))) as [number, ChannelView];
  assert.deepEqual([ended.history, ended.live], [`${live.live[0].header}ok 1\r\n`, []]);
});

test('a run command that exits non-zero leaves its channel failed; POST /console/:id/clear empties its history, and an unknown channel is a 404 (#537)', async (t) => {
  const { base, ptys, server } = await start(t);
  await postJson(`${base}${workPath(server, TASK)}/run`, { command: 'test' });
  ptys[1].emit('boom\r\n');
  ptys[1].exit(1);
  const [, listed] = (await getJson(`${base}/console`)) as [number, { status: string }[]];
  assert.equal(listed[0].status, 'failed');
  assert.equal((await postJson(`${channelUrl(base, CHANNEL)}/clear`)).status, 200);
  const [, cleared] = (await getJson(channelUrl(base, CHANNEL))) as [number, ChannelView];
  assert.deepEqual([cleared.history, cleared.live], ['', []]);
  assert.equal((await postJson(`${channelUrl(base, 'command:hive:nope')}/clear`)).status, 404);
});

// A timer fires on its own schedule: poll until the check holds, up to 3 s.
async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !check(); i += 1) await sleep(10);
  assert.ok(check(), 'condition not met in time');
}

test('a run command with a timeout is stopped when it runs out, and its console run says so (#511)', async (t) => {
  const { base, ptys, server } = await start(t, { ...TEST, timeout: '1s' });
  const run = (await (await postJson(`${base}${workPath(server, TASK)}/run`, { command: 'test' })).json()) as OpenResult;
  const pty = ptys[1];
  await waitFor(() => pty.killed > 0);
  pty.exit();
  const [, ended] = (await getJson(channelUrl(base, CHANNEL))) as [number, ChannelView];
  assert.ok(ended.history.endsWith(timeoutLine('1s')), JSON.stringify(ended.history));
  const [, listed] = (await getJson(`${base}/console`)) as [number, { status: string }[]];
  assert.equal(listed[0].status, 'failed', 'a timeout reads as a failure, whatever the kill exited with (#537)');
  await waitFor(() => !server.getState()?.terminals.some((s) => s.terminalId === run.ptyId));
});

test('a run that ends before its timeout is never stopped by it; a command without a timeout is never stopped (#511)', async (t) => {
  const quick = await start(t, { ...TEST, timeout: '1s' });
  await postJson(`${quick.base}${workPath(quick.server, TASK)}/run`, { command: 'test' });
  quick.ptys[1].exit();
  const open = await start(t);
  await postJson(`${open.base}${workPath(open.server, TASK)}/run`, { command: 'test' });
  await sleep(1_300);
  assert.deepEqual([quick.ptys[1].killed, open.ptys[1].killed], [0, 0]);
});

const LINT: Command = { ...TEST, name: 'lint', impls: [{ workspace: WORKSPACE, command: 'pnpm lint' }] };
const LINT_CHANNEL = 'command:hive:lint';
const runsOf = async (base: string): Promise<CommandRun[]> => {
  const [status, runs] = await getJson(`${base}/command-runs`);
  assert.equal(status, 200);
  return runs as CommandRun[];
};
const activityOn = (server: HiveServer): string => server.getState()?.activities.find((a) => a.kind === 'task')?.id ?? assert.fail('no activity');
const runCommand = async (base: string, server: HiveServer, command: string): Promise<string> =>
  ((await (await postJson(`${base}${workPath(server, TASK)}/run`, { command })).json()) as OpenResult).ptyId ?? assert.fail('no ptyId');

test('GET /command-runs lists a command while it runs, then how it ended; its next run\'s end replaces that (#971)', async (t) => {
  const { base, ptys, server } = await start(t);
  assert.deepEqual(await runsOf(base), [], 'a plain terminal is no command run');
  const ptyId = await runCommand(base, server, 'test');
  const [live] = await runsOf(base);
  assert.deepEqual(live, { activityId: activityOn(server), name: 'test', ptyId, channelId: CHANNEL, state: 'running', startedAt: live?.startedAt });
  assert.ok(!Number.isNaN(Date.parse(live?.startedAt ?? '')));
  ptys[1].exit(1);
  const [failed] = await runsOf(base);
  assert.deepEqual(failed, { ...live, state: 'failed', exitCode: 1, endedAt: failed?.endedAt });
  assert.ok(!Number.isNaN(Date.parse(failed?.endedAt ?? '')));
  const second = await runCommand(base, server, 'test');
  ptys[2].exit(0);
  assert.deepEqual((await runsOf(base)).map((r) => [r.ptyId, r.state, r.exitCode]), [[second, 'done', 0]]);
});

test('two live commands of one worktree are both listed, each with its own channel holding only its output (#971)', async (t) => {
  const { base, ptys, server } = await start(t, TEST, LINT);
  await runCommand(base, server, 'test');
  await runCommand(base, server, 'lint');
  assert.deepEqual((await runsOf(base)).map((r) => [r.name, r.state, r.channelId]), [['test', 'running', CHANNEL], ['lint', 'running', LINT_CHANNEL]]);
  ptys[1].emit('from test\r\n');
  ptys[2].emit('from lint\r\n');
  ptys[1].exit();
  ptys[2].exit();
  const historyOf = async (id: string): Promise<string> => ((await getJson(channelUrl(base, id)))[1] as ChannelView).history;
  const [ofTest, ofLint] = [await historyOf(CHANNEL), await historyOf(LINT_CHANNEL)];
  assert.deepEqual([ofTest.includes('from test'), ofTest.includes('from lint')], [true, false]);
  assert.deepEqual([ofLint.includes('from test'), ofLint.includes('from lint')], [false, true]);
});

test('a command the user stopped is listed as done with stopped (#971)', async (t) => {
  const { base, ptys, server } = await start(t);
  const ptyId = await runCommand(base, server, 'test');
  const stopping = postJson(`${base}/ptys/${ptyId}/stop`);
  await waitFor(() => ptys[1].killed > 0);
  ptys[1].exit(1); // what a killed ConPTY exits with
  assert.equal((await stopping).status, 200);
  const [run] = await runsOf(base);
  assert.deepEqual([run?.state, run?.exitCode, run?.stopped], ['done', 0, true]);
});

test('a run whose activity left the state is not listed (#971)', async (t) => {
  const { base, ptys, server } = await start(t);
  await runCommand(base, server, 'test');
  for (const pty of ptys) pty.exit();
  assert.equal((await runsOf(base)).length, 1);
  await server.dispatch({ type: 'worktreeGone', activityId: activityOn(server) }); // an activity with its worktree on disk outlives its task (#861)
  await server.dispatch({ type: 'closeTask', taskId: TASK, confirmed: true });
  assert.deepEqual(await runsOf(base), []);
});

// The page's /events stream: how many console events arrived so far, and its close, which the server's own close would wait for
async function consoleEvents(base: string): Promise<{ count(): number; close(): void }> {
  const abort = new AbortController();
  const res = await hiveFetch(`${base}/events`, { signal: abort.signal });
  assert.ok(res.body);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const pump = async (): Promise<void> => {
    for (let read = await reader.read(); !read.done; read = await reader.read()) text += decoder.decode(read.value, { stream: true });
  };
  void pump().catch(() => undefined); // the abort ends the read
  return { count: () => text.split('event: console').length - 1, close: () => abort.abort() };
}

test('a page that reads the runs on a console event finds the run after its begin and its end (#971)', async (t) => {
  const { base, ptys, server } = await start(t);
  const events = await consoleEvents(base);
  try {
    await runCommand(base, server, 'test');
    await waitFor(() => events.count() > 0);
    assert.deepEqual((await runsOf(base)).map((r) => r.state), ['running']);
    const before = events.count();
    ptys[1].exit(1);
    await waitFor(() => events.count() > before);
    assert.deepEqual((await runsOf(base)).map((r) => r.state), ['failed']);
  } finally {
    events.close();
  }
});

test('a typed line feeds its workspace\'s one channel for typed lines and is listed by its line; a local activity\'s run is headed by the workspace (#972)', async (t) => {
  const { base, ptys, server } = await start(t);
  await server.dispatch({ type: 'openTerminal', activityId: activityOn(server), line: 'pnpm lint' });
  await server.dispatch({ type: 'openLocalTerminal', workspace: WORKSPACE, cwd: '/repo', line: 'pwd' });
  await waitFor(() => ptys.length === 3);
  await waitFor(() => server.getState()?.terminals.length === 3);
  const listed = await runsOf(base);
  assert.deepEqual(listed.map((r) => [r.activityId, r.line, 'name' in r, r.channelId, r.state]), [
    [activityOn(server), 'pnpm lint', false, 'line:hive', 'running'],
    [localActivityId(WORKSPACE), 'pwd', false, 'line:hive', 'running'],
  ]);
  const [, view] = (await getJson(channelUrl(base, 'line:hive'))) as [number, ChannelView];
  assert.deepEqual(view.live.map((r) => r.header.replace(/\d\d:\d\d:\d\d/, 'T')), ['── #1 · T ──\r\n', '── hive · T ──\r\n']);
  ptys[1].emit('> pnpm lint\r\nok\r\n');
  ptys[1].exit(3);
  const [ended] = await runsOf(base);
  assert.deepEqual([ended?.state, ended?.exitCode, typeof ended?.endedAt], ['failed', 3, 'string']);
  const [, after] = (await getJson(channelUrl(base, 'line:hive'))) as [number, ChannelView];
  assert.ok(after.history.endsWith('> pnpm lint\r\nok\r\n'), after.history);
});

test('GET /command-lines answers a workspace\'s typed lines, newest first and each once, a task\'s and the local activity\'s alike; an unknown workspace is a 404 (#972)', async (t) => {
  const { base, server } = await start(t);
  const lines = (workspace: string): Promise<[number, unknown]> => getJson(`${base}/command-lines?workspace=${workspace}`);
  assert.deepEqual(await lines(WORKSPACE), [200, []]);
  const local = `/activities/${encodeURIComponent(localActivityId(WORKSPACE))}`;
  for (const [path, line] of [[workPath(server, TASK), 'a'], [local, 'b'], [workPath(server, TASK), 'a']]) assert.equal((await postJson(`${base}${path}/run`, { line })).status, 200);
  await runCommand(base, server, 'test');
  const [, listed] = (await lines(WORKSPACE)) as [number, { line: string; lastRunAt: string }[]];
  assert.deepEqual(listed.map((r) => r.line), ['a', 'b']);
  assert.equal(listed[0].lastRunAt, (await runsOf(base)).filter((r) => r.line === 'a').at(-1)?.startedAt, 'its last start');
  assert.deepEqual(await lines('nope'), [404, { error: 'workspace desconhecido' }]);
  assert.equal((await getJson(`${base}/command-lines`))[0], 404);
});

test('a typed line the user stopped is listed as done with stopped (#972)', async (t) => {
  const { base, ptys, server } = await start(t);
  const { ptyId } = (await (await postJson(`${base}${workPath(server, TASK)}/run`, { line: 'sleep 300' })).json()) as OpenResult;
  const stopping = postJson(`${base}/ptys/${ptyId}/stop`);
  await waitFor(() => ptys[1].killed > 0);
  ptys[1].exit(1);
  assert.equal((await stopping).status, 200);
  const [run] = await runsOf(base);
  assert.deepEqual([run?.line, run?.state, run?.exitCode, run?.stopped], ['sleep 300', 'done', 0, true]);
});

test('a typed line\'s text is in none of the Hive\'s files, while it runs and after it, at debug (#972)', async (t) => {
  const { base, ptys, server, home } = await start(t);
  const filesWith = async (text: string): Promise<string[]> => {
    const files = ['hive.log', 'facts.jsonl', 'state.json'];
    const held = await Promise.all(files.map(async (file) => (await readFile(join(home, file), 'utf8')).includes(text)));
    return files.filter((_file, i) => held[i]);
  };
  const res = await postJson(`${base}${workPath(server, TASK)}/run`, { line: 'TOKEN=marker-972 true' });
  const { ptyId = assert.fail('no ptyId') } = (await res.json()) as OpenResult;
  await server.dispatch({ type: 'setSignal', signal: 'yellow' }); // one more save, with the run live
  assert.deepEqual(await filesWith('marker-972'), []);
  ptys[1].exit(1);
  await waitFor(() => !server.getState()?.terminals.some((s) => s.terminalId === ptyId));
  await server.dispatch({ type: 'setSignal', signal: 'red' });
  assert.deepEqual(await filesWith('marker-972'), []);
  assert.deepEqual([(await filesWith('spawnTerminal')).includes('hive.log'), (await filesWith('terminal.ended')).includes('facts.jsonl')], [true, true], 'the run itself was recorded');
});
