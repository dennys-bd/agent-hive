import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeCredentials } from '../src/credentials.js';
import { runTmpDir } from '../src/run-tmp.js';
import { createServer, type HiveServer, type ServerDeps } from '../src/server.js';
import { ptyCommand } from '../src/spawn.js';
import type { Activity, AgentAvailability, McpSettings, Task, Exec, MachinesAnswer, SettingsBody, SettingsInfo, Worker } from '../src/types.js';
import { activityOf, localActivityId } from '../src/activities.js';
import type { LegacyStage } from '../src/config-migrate.js';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT, SPAWN_FAILED } from '../src/types.js';
import { bodyFlows, AUTH, GITHUB_ENTRY, STAGES, fakeLog, fakeSourceFactory, fakeSpawn, type FakeWorker, launchFlag, move, onOwnStages, plainArgs, WORKSPACE, workspacesAt, tempHive, withToplevel, writeTranscript } from './fakes.js';
import { fakeMachine, fakeMachines, HOST_PATHS } from './fake-machine.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { CODEX_TURN, codexHook } from './fixtures/codex-hooks.js';
import { createDetected } from '../src/detected.js';
import { fixedDetected } from './fixtures/detected.js';
import { tempDir } from './temp-dir.js';
import { copilotOnMachine } from './fixtures/accounts.js';

// The agent a stage run starts (#516), end to end through the server: the detection, the resolution and the refusal before any worktree.
const REFUSAL = 'agent claude is not on PATH: install it, then restart the Hive';
const BODY: Omit<SettingsBody, 'workspaces'> = {
  prefix: 'HIVE', auth: AUTH, sources: [GITHUB_ENTRY], flows: bodyFlows(STAGES),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true,
  defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} }, commands: [], commandSemaphores: [],
};

interface Started { base: string; server: HiveServer; workers: FakeWorker[]; calls: string[][] }

const postJson = (url: string, body: unknown): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body) });
const task0 = (server: HiveServer): Task => server.getState()!.tasks[0];
// Its live activity (#629): the run fields
const work0 = (server: HiveServer): Activity | undefined => activityOf(server.getState()!, task0(server).item.itemId);
const worker0 = (server: HiveServer): Worker => server.getState()!.workers[0];

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i += 1) await sleep(5);
  assert.ok(check(), 'condition not met in time');
}

// `cap` is the state's worker cap: one by default, so the fake source's task starts. `machineAgents` (#946): the local machine is a fake
// whose info() lists them, over the same exec and launch, so boot's list (extra.agents) and the machine's can differ
async function start(t: TestContext, body: Omit<SettingsBody, 'workspaces'> = BODY, extra: Partial<ServerDeps> = {}, cap = 1, machineAgents?: AgentAvailability[]): Promise<Started> {
  const { home, repo } = await tempHive(t, cap);
  const { spawn, workers } = fakeSpawn();
  const calls: string[][] = [];
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args]);
    return { stdout: '' };
  };
  const run = withToplevel(extra.exec ?? exec);
  const machines = machineAgents === undefined ? {} : { machines: fakeMachines(fakeMachine({ exec: run, launch: spawn, home, agents: machineAgents })) };
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: spawn, ...extra, ...machines, exec: run });
  const port = await server.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await postJson(`${base}/settings`, { workspaces: workspacesAt(repo), ...body })).status, 200);
  await server.poll();
  await server.dispatch({ type: 'setSignal', signal: 'green' });
  return { base, server, workers, calls };
}

test('an agent boot did not find is refused before any worktree: the task keeps the reason, no worker starts and the worker frees (#516)', async (t) => {
  const { server, workers, calls } = await start(t, BODY, { detected: fixedDetected([{ agent: 'claude', available: false }]) });
  await waitFor(() => work0(server)?.error !== undefined);
  assert.equal(work0(server)?.error, SPAWN_FAILED + REFUSAL);
  assert.equal(workers.length, 0, 'nothing was launched');
  assert.equal(worker0(server).status, 'empty', 'the worker is free again');
  assert.equal(calls.some((c) => c.includes('worktree')), false, 'no worktree step ran');
});

const CLAUDE_ONLY: AgentAvailability[] = [{ agent: 'claude', available: true }];
const NO_CLAUDE: AgentAvailability[] = [{ agent: 'claude', available: false }];
const SESSIONS = `/activities/${encodeURIComponent(localActivityId(WORKSPACE))}/sessions`;

test('a stage run and a session read their machine\'s agents, not boot\'s list: claude runs on a machine that has it though boot did not find it (#946)', async (t) => {
  const staged = await start(t, BODY, { detected: fixedDetected(NO_CLAUDE) }, 1, CLAUDE_ONLY);
  await waitFor(() => staged.workers.length === 1);
  const free = await start(t, BODY, { detected: fixedDetected(NO_CLAUDE) }, 0, CLAUDE_ONLY);
  assert.equal((await postJson(`${free.base}${SESSIONS}`, { kind: 'claude' })).status, 200);
  assert.equal(free.workers.length, 1);
});

test('a machine without the agent refuses the stage run and the session with the local words, before any worktree, though boot found it (#946)', async (t) => {
  const staged = await start(t, BODY, { detected: fixedDetected(CLAUDE_ONLY) }, 1, NO_CLAUDE);
  await waitFor(() => work0(staged.server)?.error !== undefined);
  assert.deepEqual([work0(staged.server)?.error, staged.workers.length], [SPAWN_FAILED + REFUSAL, 0]);
  assert.equal(staged.calls.some((c) => c.includes('worktree')), false, 'no worktree step ran');
  const { log, lines } = fakeLog();
  const free = await start(t, BODY, { detected: fixedDetected(CLAUDE_ONLY), log }, 0, NO_CLAUDE);
  await postJson(`${free.base}${SESSIONS}`, { kind: 'claude' });
  await waitFor(() => lines.some((line) => line.includes('spawnFailed') && line.includes(REFUSAL)));
  assert.equal(free.workers.length, 0, 'refused before a pty');
});

test('a start checks the machine for the blocked session\'s agent, not the stage\'s: the session resumes though the stage changed meanwhile to an agent the machine lacks (#1196)', async (t) => {
  const { base, server, workers } = await start(t, BODY, { detected: fixedDetected(CLAUDE_ONLY) }, 1, CLAUDE_ONLY);
  await waitFor(() => workers.length === 1);
  const session = work0(server)!.sessionId!;
  await server.dispatch({ type: 'setSignal', signal: 'red' }); // only the start below runs it
  await server.dispatch({ type: 'stop', ptyId: workers[0].launch.ptyId, block: true });
  await writeTranscript(workers[0].launch.cwd, session);
  workers[0].handlers.onExit();
  await waitFor(() => work0(server)?.workerId === undefined);
  await server.dispatch({ type: 'setStages', flows: server.getState()!.flows.map((flow) => ({ ...flow, stages: flow.stages.map((stage) => ({ ...stage, agent: 'codex' as const })) })) });
  const answer = await postJson(`${base}/tasks/${encodeURIComponent(task0(server).item.itemId)}/start`, {});
  assert.deepEqual([answer.status, await answer.json()], [200, { ok: true }]);
  await waitFor(() => workers.length === 2);
  assert.deepEqual(plainArgs(workers[1].launch), ['--resume', session]);
});

test("a stage's agent and modelo reach the launch as typed; claude's command line is unchanged (#516)", async (t) => {
  const stage = { ...STAGES[0], agent: 'claude' as const, model: 'sonnet' };
  const { server, workers } = await start(t, { ...BODY, flows: bodyFlows([stage] )});
  await waitFor(() => workers.length === 1);
  const { launch } = workers[0];
  assert.deepEqual(plainArgs(launch), ['--model', 'sonnet', '--session-id', work0(server)!.sessionId!]);
  assert.deepEqual(plainArgs(launch).slice(0, 2), ['--model', 'sonnet']);
  assert.match(ptyCommand(launch), /^cd '[^']+' && HIVE_PTY_ID=\S+ HIVE_PORT=\d+ 'claude' /);
});

test('GET /settings lists the agents found on boot; without detection every agent is available (#516)', async (t) => {
  const agents: AgentAvailability[] = [{ agent: 'claude', available: false }];
  const detected = await start(t, BODY, { detected: fixedDetected(agents) }, 0);
  assert.deepEqual(((await (await hiveFetch(`${detected.base}/settings`)).json()) as SettingsInfo).agents, agents);
  const plain = await start(t, BODY, {}, 0);
  assert.deepEqual(((await (await hiveFetch(`${plain.base}/settings`)).json()) as SettingsInfo).agents, [{ agent: 'claude', available: true }, { agent: 'codex', available: true }, { agent: 'copilot', available: true }]);
});

test('the live state holds the config\'s default agent from the first save on (#925)', async (t) => {
  const { server } = await start(t);
  assert.equal(server.getState()!.defaultAgent, 'claude');
});

test('the stage run\'s worker records the agent it runs (#925)', async (t) => {
  const { server, workers } = await start(t);
  await waitFor(() => workers.length === 1);
  assert.equal(worker0(server).agent, 'claude');
});

test('agentArgs of the stage\'s agent reaches its launch after the Hive\'s flags and before the model and the session (#924)', async (t) => {
  const stage = { ...STAGES[0], model: 'sonnet' };
  const { server, workers } = await start(t, { ...BODY, flows: bodyFlows([stage]), agentArgs: { claude: ['--permission-mode', 'auto'], codex: [], copilot: [] } });
  await waitFor(() => workers.length === 1);
  assert.deepEqual(plainArgs(workers[0].launch), ['--permission-mode', 'auto', '--model', 'sonnet', '--session-id', work0(server)!.sessionId!]);
  assert.match(ptyCommand(workers[0].launch), / '--permission-mode' 'auto' '--model' 'sonnet' '--session-id' /);
});

test('a codex stage starts codex with its overrides, the trust bypass and the stage\'s model; the MCP secret is in its env and in no argv word (#927)', async (t) => {
  const stage = { ...STAGES[0], agent: 'codex' as const, model: 'gpt-5.6-terra' };
  const { workers } = await start(t, { ...BODY, flows: bodyFlows([stage] )});
  await waitFor(() => workers.length === 1);
  const { launch } = workers[0];
  const pairs = (launch.agent?.argv ?? []).flatMap((arg) => (typeof arg === 'string' ? [] : [arg[1]]));
  assert.equal(launch.agent?.command, 'codex');
  assert.deepEqual(plainArgs(launch), ['--dangerously-bypass-hook-trust', '-m', 'gpt-5.6-terra']);
  assert.ok(pairs.includes(`mcp_servers.hive.http_headers={"x-hive-pty"="${launch.ptyId}"}`));
  assert.ok(pairs.some((pair) => pair.startsWith('developer_instructions=')), 'the stage protocol, as text');
  assert.ok(pairs.includes(`projects={${JSON.stringify(launch.cwd)}={trust_level="trusted"}}`), 'the worktree it starts in');
  assert.equal(launch.env?.HIVE_MCP_SECRET, SECRET);
  assert.equal(JSON.stringify(launch.agent?.argv).includes(SECRET), false);
});

// What a worker's hook command posts: the JSON on the body, the worker on the header
const hookEvent = (base: string, ptyId: string, payload: unknown): Promise<Response> =>
  hiveFetch(`${base}/hooks/event`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-pty': ptyId }, body: JSON.stringify(payload) });

// plan, then dev in the same session, both on codex: the Stop after hive_done continues in place (#167)
const CODEX_CONTINUE: LegacyStage[] = [
  { name: 'plan', from: { board: ['Ready'] }, onFinish: { board: [move('In progress')] }, prompt: '/hive-plan {url}', agent: 'codex' },
  { name: 'dev', from: { board: ['In progress'] }, onStart: { board: [move('In progress')] }, prompt: '/hive-build {url}', session: 'continue', agent: 'codex' },
];

test('a codex stage\'s Stop after hive_done with a continue stage next is answered with the block reply, and the worker is working again (#928, finding §2)', async (t) => {
  const { base, server, workers } = await start(t, onOwnStages({ ...BODY, flows: bodyFlows(CODEX_CONTINUE )}));
  await waitFor(() => workers.length === 1);
  const ptyId = worker0(server).runId!;
  assert.equal((await hookEvent(base, ptyId, CODEX_TURN.SessionStart)).status, 204);
  await server.dispatch({ type: 'done', ptyId }); // what hive_done dispatches (src/mcp.ts)
  const stop = await hookEvent(base, ptyId, CODEX_TURN.Stop);
  assert.equal(stop.status, 200);
  assert.deepEqual(await stop.json(), { decision: 'block', reason: '/hive-build https://github.com/acme/r/issues/1' });
  assert.deepEqual([worker0(server).status, worker0(server).runId, task0(server).stage, workers.length], ['working', ptyId, 'dev', 1]);
});

test('a codex worker\'s SessionEnd is dropped at the route: 204, a debug line, and the worker keeps running (#928, finding §8)', async (t) => {
  const { log, lines } = fakeLog();
  const { base, server, workers } = await start(t, { ...BODY, flows: bodyFlows([{ ...STAGES[0], agent: 'codex' as const }] )}, { log });
  await waitFor(() => workers.length === 1);
  const ptyId = worker0(server).runId!;
  await hookEvent(base, ptyId, CODEX_TURN.SessionStart);
  assert.equal((await hookEvent(base, ptyId, codexHook('SessionEnd', { reason: 'other' }))).status, 204); // what /clear sends
  assert.deepEqual([worker0(server).runId, worker0(server).status === 'empty', workers.length], [ptyId, false, 1]);
  assert.ok(lines.includes('DEBUG hook ignored: codex SessionEnd'), lines.join('\n'));
});

test('a forged hook whose event name is not a string never reaches the runner or the log line, and never errors (#928)', async (t) => {
  const { base, server, workers } = await start(t, { ...BODY, flows: bodyFlows([{ ...STAGES[0], agent: 'codex' as const }] )});
  await waitFor(() => workers.length === 1);
  const ptyId = worker0(server).runId!;
  for (const name of [{ toString: 'x' }, ['Stop'], 7]) {
    assert.equal((await hookEvent(base, ptyId, { hook_event_name: name, agent_id: 'a' })).status, 204, JSON.stringify(name));
  }
  assert.deepEqual([worker0(server).runId, workers.length], [ptyId, 1]);
});

const MCP_ON: McpSettings = { off: [], servers: [
  { name: 'docs', url: 'https://mcp.example.com/mcp', authHeader: 'Authorization', workspace: WORKSPACE, on: true },
  { name: 'idle', command: 'npx', args: ['idle-mcp'], workspace: null, on: false },
] };

async function storedValue(t: TestContext): Promise<NodeJS.ProcessEnv> {
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'cred-') };
  await writeCredentials({ mcp: { docs: { value: 'Bearer t0k' } } }, env);
  return env;
}

test('a codex stage run gets its workspace\'s switched-on servers as -c overrides and the header value in its env, never an argv word (#333)', async (t) => {
  const stage = { ...STAGES[0], agent: 'codex' as const };
  const { workers } = await start(t, { ...BODY, flows: bodyFlows([stage]), mcp: MCP_ON }, { credentialsEnv: await storedValue(t) });
  await waitFor(() => workers.length === 1);
  const { launch } = workers[0];
  const pairs = (launch.agent?.argv ?? []).flatMap((arg) => (typeof arg === 'string' ? [] : [arg[1]]));
  assert.ok(pairs.includes('mcp_servers.docs.url="https://mcp.example.com/mcp"'));
  assert.ok(pairs.includes('mcp_servers.docs.env_http_headers={"Authorization"="HIVE_MCP_TOKEN_0"}'));
  assert.equal(pairs.some((pair) => pair.startsWith('mcp_servers.idle')), false, 'a server switched off reaches no run');
  assert.equal(launch.env?.HIVE_MCP_TOKEN_0, 'Bearer t0k');
  assert.equal(JSON.stringify(launch.agent?.argv).includes('t0k'), false);
});

test('a claude stage run\'s MCP file holds the Hive\'s server and its workspace\'s switched-on servers with the header value (#333)', async (t) => {
  const { workers } = await start(t, { ...BODY, mcp: MCP_ON }, { credentialsEnv: await storedValue(t) });
  await waitFor(() => workers.length === 1);
  const file = JSON.parse(await readFile(launchFlag(workers[0].launch, '--mcp-config') ?? '', 'utf8')) as { mcpServers: Record<string, unknown> };
  assert.deepEqual(Object.keys(file.mcpServers), ['hive', 'docs']);
  assert.deepEqual(file.mcpServers.docs, { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer t0k' } });
});

const MODELS = { agentModels: { claude: 'opus', codex: null, copilot: null } };

test('a stage with no model launches its agent\'s default model; with none, no model flag (#482)', async (t) => {
  const { server, workers } = await start(t, { ...BODY, ...MODELS });
  await waitFor(() => workers.length === 1);
  assert.deepEqual(plainArgs(workers[0].launch), ['--model', 'opus', '--session-id', work0(server)!.sessionId!]);
  const plain = await start(t);
  await waitFor(() => plain.workers.length === 1);
  assert.equal(plainArgs(plain.workers[0].launch).includes('--model'), false);
});

test('a free session opened with no model launches the default; its own pick wins; a disabled agent never starts (#482)', async (t) => {
  const { base, workers } = await start(t, { ...BODY, ...MODELS }, {}, 0);
  const url = `${base}/activities/${encodeURIComponent(localActivityId(WORKSPACE))}/sessions`;
  assert.equal((await postJson(url, { kind: 'claude' })).status, 200);
  assert.deepEqual(plainArgs(workers[0].launch).slice(0, 2), ['--model', 'opus']);
  assert.equal((await postJson(url, { kind: 'claude', model: 'sonnet' })).status, 200);
  assert.deepEqual(plainArgs(workers[1].launch).slice(0, 2), ['--model', 'sonnet']);
  const off = await start(t, { ...BODY, agentEnabled: { claude: true, codex: false, copilot: false } }, {}, 0);
  await postJson(`${off.base}/activities/${encodeURIComponent(localActivityId(WORKSPACE))}/sessions`, { kind: 'codex' });
  assert.equal(off.workers.length, 0, 'refused before a pty: spawnFailed with the reason');
});

test('a copilot stage starts copilot with its MCP file, the Hive\'s tools allowed, the prompt behind -i and the protocol in its run\'s instructions folder; no secret in an argv word (#873)', async (t) => {
  copilotOnMachine(t); // #962: not about the account
  const stage = { ...STAGES[0], agent: 'copilot' as const, model: 'claude-sonnet-5.5' };
  const { workers } = await start(t, { ...BODY, agentEnabled: { claude: true, codex: true, copilot: true }, flows: bodyFlows([stage]) });
  await waitFor(() => workers.length === 1);
  const { launch } = workers[0];
  t.after(() => rm(runTmpDir(launch.ptyId, HOST_PATHS), { recursive: true, force: true })); // the fake pool never runs the pty that would remove it
  assert.deepEqual([launch.agent?.command, launch.agent?.promptFlag], ['copilot', '-i']);
  assert.ok(launchFlag(launch, '--additional-mcp-config')?.endsWith(`${launch.ptyId}.mcp.json`));
  const plain = plainArgs(launch);
  assert.deepEqual([plain[0], plain[1], ...plain.slice(-2)], ['--allow-tool=hive', '--session-id', '--model', 'claude-sonnet-5.5']);
  const dir = join(runTmpDir(launch.ptyId, HOST_PATHS), 'copilot-instructions');
  assert.deepEqual([launch.env?.COPILOT_CUSTOM_INSTRUCTIONS_DIRS, launch.env?.COPILOT_AUTO_UPDATE, launch.env?.COPILOT_DISABLE_RESUME_AUTO_CD], [dir, 'false', '1']);
  assert.ok((await readFile(join(dir, 'hive.instructions.md'), 'utf8')).startsWith('---\napplyTo: "**"\n---\n\n'));
  assert.equal(JSON.stringify(launch.agent?.argv).includes(SECRET), false);
});

test('a SessionStart reads the worktree\'s branch on the worker\'s machine, not the host\'s: a distro\'s path means nothing to the host\'s git (#948)', async (t) => {
  const asked: string[][] = [];
  const exec: Exec = async (file, args) => {
    asked.push([file, ...args]);
    return { stdout: args.includes('--show-current') ? 'hive-1-on-the-machine\n' : '' };
  };
  const { base, server, workers } = await start(t, BODY, { exec }, 1, CLAUDE_ONLY);
  await waitFor(() => workers.length === 1);
  const cwd = '/machine-only/hive-1-from-ready'; // no such folder on the host: only the machine answers for it
  const payload = { hook_event_name: 'SessionStart', session_id: '0b7e7c6a-1d1e-4d8e-9a43-5d1a2b3c4d5e', cwd };
  assert.equal((await hookEvent(base, worker0(server).runId!, payload)).status, 204);
  await waitFor(() => work0(server)?.worktree === cwd);
  assert.equal(work0(server)?.branch, 'hive-1-on-the-machine');
  assert.ok(asked.some((call) => call.join(' ') === `git -C ${cwd} branch --show-current`), asked.map((c) => c.join(' ')).join('\n'));
});

test('POST /tools/check runs the detection again: GET /settings and a session on the local machine read the new agents, with no restart (#657)', async (t) => {
  const before = { agents: NO_CLAUDE, tools: [] };
  const after = { agents: CLAUDE_ONLY, tools: [{ tool: 'git' as const, available: true, version: 'git version 2.47.0' }] };
  const { log, lines } = fakeLog();
  const free = await start(t, BODY, { detected: createDetected(async () => after, before), log }, 0);
  const settings = async (): Promise<SettingsInfo> => (await (await hiveFetch(`${free.base}/settings`)).json()) as SettingsInfo;
  assert.deepEqual([(await settings()).agents, (await settings()).tools], [NO_CLAUDE, []]);
  await postJson(`${free.base}${SESSIONS}`, { kind: 'claude' });
  await waitFor(() => lines.some((line) => line.includes('spawnFailed') && line.includes(REFUSAL)));
  const checked = await postJson(`${free.base}/tools/check`, {});
  const [local] = ((await checked.json()) as MachinesAnswer).machines;
  assert.deepEqual([checked.status, local?.id, local?.agents, local?.tools], [200, 'local', after.agents, after.tools]);
  assert.deepEqual([(await settings()).agents, (await settings()).tools], [after.agents, after.tools]);
  assert.equal((await postJson(`${free.base}${SESSIONS}`, { kind: 'claude' })).status, 200);
  assert.equal(free.workers.length, 1, "the local machine's info().agents read the new list");
});
