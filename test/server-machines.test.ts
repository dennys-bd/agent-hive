import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { ALL_AGENTS } from '../src/agents.js';
import { createDetected } from '../src/detected.js';
import type { GhToken } from '../src/github-token.js';
import { createMachines, unavailableMachine } from '../src/machines.js';
import { type MachineRouteDeps, machinesAnswer, nodeTeller, registerMachineRoutes } from '../src/server-machines.js';
import { TOOL_PAGES } from '../src/tool-pages.js';
import type { AccountsConfig, AgentAvailability, Config, Exec, MachinesAnswer, MachinesEvent, MachineStatus, MachineTool, ToolAvailability } from '../src/types.js';
import type { VersionedMachine } from '../src/wsl/distro-status.js';
import type { DistroTools } from '../src/wsl/distro-tools.js';
import type { WslDeps } from '../src/wsl/wsl-exe.js';
import { FAKE_WSL, runBuffer } from './fake-distro.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';
import { fixedDetected } from './fixtures/detected.js';

const LOCAL_AGENTS: AgentAvailability[] = [{ agent: 'claude', available: true }, { agent: 'codex', available: true }, { agent: 'copilot', available: false }];
const LOCAL_TOOLS: ToolAvailability[] = [{ tool: 'git', available: true, version: 'git version 2.52.0' }, { tool: 'gh', available: true }, { tool: 'glab', available: false }];
const THREE = { FAKE_WSL_DISTROS: 'A,B,C', FAKE_WSL_RUNNING: 'A,B' }; // C is installed and stopped
const TOOLS_24: MachineTool[] = [
  { tool: 'git', available: true, version: 'git version 2.43.0' }, { tool: 'gh', available: true, version: 'gh version 2.97.0' },
  { tool: 'glab', available: true, version: 'glab 1.2.3' }, { tool: 'node', available: true, version: 'v24.11.0' },
];
const TOOLS_20 = TOOLS_24.map((tool) => (tool.tool === 'node' ? { ...tool, version: 'v20.19.0' } : tool));
const FOUND: AgentAvailability[] = [{ agent: 'claude', available: true, version: '2.1.334' }, { agent: 'codex', available: true, version: '0.98.0' }, { agent: 'copilot', available: false }];
const readOf = (tools: MachineTool[]): DistroTools => ({ tools, agents: FOUND, path: '/usr/bin' });

const wslWith = (env: NodeJS.ProcessEnv, command: readonly string[] = [process.execPath, FAKE_WSL]): WslDeps => ({ command, run: runBuffer, env: { ...process.env, ...env } });
const NO_WSL = wslWith({}, ['/no/such/wsl.exe']);

// A workspace on each machine named, and one flow whose only stage runs claude
const configOn = (machines: string[], accounts: AccountsConfig = {}): Config =>
  ({ accounts, defaultAgent: 'claude', comb: { workspaces: machines.map((machine) => ({ machine })), flows: [{ name: 'f', stages: [{ name: 's', prompt: 'x' }], transitions: [] }] } }) as unknown as Config;

interface Over { platform?: NodeJS.Platform; wsl?: WslDeps; config?: Config; gh?: Partial<GhToken>; local?: Parameters<typeof fakeMachine>[0]; reads?: Record<string, DistroTools | undefined>; winget?: boolean; held?: Record<string, string> }
interface Rig { deps: MachineRouteDeps; built: string[]; asked: string[]; calls: string[]; reads: string[]; invalidated: string[]; detections: string[]; forgotten: string[] }

// The registry on win32 (every lane runs it): A is a ready distro whose claude is logged in, any other one whose node is old. `built`: every
// distro whose machine was made, and `asked`: every machine whose gh holder was, the only ways a call could reach one. Nothing here runs a CLI
function rig({ platform = 'win32', wsl = wslWith(THREE), config, gh = {}, local, reads = {}, winget = true, held = {} }: Over = {}): Rig {
  const built: string[] = [];
  const asked: string[] = [];
  const calls: string[] = [];
  const read: string[] = [];
  const invalidated: string[] = [];
  const detections: string[] = [];
  const states = new Map(Object.entries(held));
  const forgotten: string[] = [];
  const store = { stateOf: (id: string) => states.get(id), forget: (id: string) => { forgotten.push(id); if (states.get(id) !== 'node_downloading') states.delete(id); } };
  const execOf = (id: string): Exec => async (file) => {
    calls.push(`${id} ${file}`);
    return { stdout: file === 'claude' ? '{"loggedIn": true}' : '' };
  };
  const readTools = (distro: string, tools: MachineTool[]) => async (): Promise<DistroTools | undefined> => {
    read.push(distro);
    return distro in reads ? reads[distro] : readOf(tools);
  };
  const machines = createMachines({
    local: fakeMachine({ agents: LOCAL_AGENTS, exec: execOf('local'), ...local }), platform: 'win32',
    wsl: (distro) => {
      built.push(distro);
      const id = `wsl:${distro}`;
      const ready: VersionedMachine = { ...fakeWsl(distro, { agents: ALL_AGENTS, exec: execOf(id) }), wslVersion: () => 2, readTools: readTools(distro, TOOLS_24) };
      const old: VersionedMachine = { ...unavailableMachine(id, 'node_old'), readTools: readTools(distro, TOOLS_20) };
      return distro === 'A' ? ready : old;
    },
  });
  const ghOf = (id: string): GhToken => {
    asked.push(id);
    return { token: async () => 'a-token', login: async () => `gh-of-${id}`, invalidate: () => { invalidated.push(id); }, ...gh };
  };
  return { deps: { machines, platform, wsl, config: () => config, detected: fixedDetected(LOCAL_AGENTS, LOCAL_TOOLS), ghOf, language: () => 'en', onDetected: async () => { detections.push('detected'); }, hasWinget: () => winget, ...store }, built, asked, calls, reads: read, invalidated, detections, forgotten };
}

async function serve(t: TestContext, deps: MachineRouteDeps): Promise<string> {
  const app = express();
  app.use(express.json());
  registerMachineRoutes(app, deps);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function answered(t: TestContext, deps: MachineRouteDeps): Promise<MachinesAnswer> {
  const res = await fetch(`${await serve(t, deps)}/machines`);
  assert.equal(res.status, 200);
  return (await res.json()) as MachinesAnswer;
}

const listed = async (t: TestContext, deps: MachineRouteDeps): Promise<MachineStatus[]> => (await answered(t, deps)).machines;
const optional = (what: 'copilot' | 'glab') => ({ what, kind: 'install' as const, level: 'optional' as const, url: TOOL_PAGES[what] });

const LOCAL: MachineStatus = {
  id: 'local', status: 'ready', used: false, agents: LOCAL_AGENTS, tools: LOCAL_TOOLS,
  logins: { claude: { loggedIn: true }, gh: { loggedIn: true, account: 'gh-of-local' } }, lacks: [optional('copilot'), optional('glab')],
};

test('GET /machines off win32 answers local alone with its tools, logins and lacks, no WSL fact, and runs no wsl.exe (#946, #1323, #1324)', async (t) => {
  const r = rig({ platform: 'darwin', wsl: NO_WSL, config: configOn(['local']) });
  assert.deepEqual(await answered(t, r.deps), { machines: [{ ...LOCAL, used: true }] });
  assert.deepEqual(r.built, []);
});

test('GET /machines on win32 with a wsl.exe that fails answers local alone and wsl false; in setup mode no machine is used (#946, #1323)', async (t) => {
  const r = rig({ wsl: NO_WSL });
  assert.deepEqual(await answered(t, r.deps), { machines: [LOCAL], wsl: false, winget: true });
  assert.deepEqual(r.built, []);
});

test('GET /machines on win32 with distros answers wsl true and the default one, a stopped distro included (#1323)', async (t) => {
  const { machines, ...facts } = await answered(t, rig({ wsl: wslWith({ ...THREE, FAKE_WSL_DEFAULT: 'C' }) }).deps);
  assert.deepEqual(facts, { wsl: true, defaultDistro: 'C', winget: true });
  assert.deepEqual(machines.map((m) => m.id), ['local', 'wsl:A', 'wsl:B', 'wsl:C']);
});

test('a Windows with no winget says so (#1337)', async (t) => {
  assert.equal((await answered(t, rig({ wsl: NO_WSL, winget: false }).deps)).winget, false);
});

test('a used distro is read: a ready one with its versions and logins, one with an old node with its tools and a blocking lack; a stopped one is never asked (#1324)', async (t) => {
  const r = rig({ config: configOn(['wsl:A', 'wsl:B', 'wsl:C']) });
  const [, ...distros] = await listed(t, r.deps);
  assert.deepEqual(distros, [
    {
      id: 'wsl:A', status: 'ready', used: true, wslVersion: 2, tools: TOOLS_24, agents: FOUND,
      logins: { claude: { loggedIn: true }, gh: { loggedIn: true, account: 'gh-of-wsl:A' } }, lacks: [optional('copilot')],
    },
    { id: 'wsl:B', status: 'node_old', used: true, wslVersion: null, tools: TOOLS_20, agents: FOUND, lacks: [{ what: 'node', kind: 'install', level: 'blocking', url: TOOL_PAGES.node }, optional('copilot')] },
    { id: 'wsl:C', status: 'stopped', used: true, lacks: [] },
  ]);
  assert.deepEqual([r.built.sort(), r.asked.sort()], [['A', 'B'], ['local', 'wsl:A', 'wsl:B']], 'nothing of the stopped distro was made');
});

test('a running distro no workspace uses is listed as not checked, and nothing of it is made (#1324)', async (t) => {
  const r = rig({ config: configOn(['local']) });
  const [, ...distros] = await listed(t, r.deps);
  assert.deepEqual(distros, [
    { id: 'wsl:A', status: 'not_checked', used: false, lacks: [] }, { id: 'wsl:B', status: 'not_checked', used: false, lacks: [] }, { id: 'wsl:C', status: 'stopped', used: false, lacks: [] },
  ]);
  assert.deepEqual([r.built, r.asked, r.reads], [[], ['local'], []]);
});

test('a chosen account skips its own login check on every machine (#946, #1324)', async (t) => {
  const claude = rig({ config: configOn(['wsl:A'], { claude: 'work' }) });
  assert.deepEqual((await listed(t, claude.deps)).slice(0, 2).map((m) => Object.keys(m.logins ?? {})), [['gh'], ['gh']]);
  assert.ok(!claude.calls.some((call) => call.endsWith('claude')), claude.calls.join(','));
  const noToken = async (): Promise<string> => assert.fail('gh was asked');
  const github = rig({ config: configOn(['wsl:A'], { github: 'work' }), gh: { token: noToken, login: noToken } });
  assert.deepEqual((await listed(t, github.deps)).slice(0, 2).map((m) => Object.keys(m.logins ?? {})), [['claude'], ['claude']]);
});

test('a distro\'s gh with no login is an optional lack; one whose name cannot be read is logged in with no account (#1324)', async (t) => {
  const config = configOn(['wsl:A']);
  const [, out] = await listed(t, rig({ config, gh: { token: async () => { throw new Error('no token'); } } }).deps);
  assert.deepEqual([out?.logins?.gh, out?.lacks], [{ loggedIn: false }, [optional('copilot'), { what: 'gh', kind: 'login', level: 'optional', url: TOOL_PAGES.gh }]]);
  const [, nameless] = await listed(t, rig({ config, gh: { login: async () => '' } }).deps);
  assert.deepEqual(nameless?.logins?.gh, { loggedIn: true });
});

test('a read that fails leaves the tools out, the distro ready with the machine\'s own agents, and nothing lacking (#1324)', async (t) => {
  const [, a] = await listed(t, rig({ config: configOn(['wsl:A']), reads: { A: undefined } }).deps);
  assert.deepEqual(a, {
    id: 'wsl:A', status: 'ready', used: true, wslVersion: 2, logins: { claude: { loggedIn: true } }, lacks: [],
    agents: [...ALL_AGENTS],
  });
});

test('a Windows without Git for Windows lacks it, blocking with a local workspace and optional without one (#1324)', async (t) => {
  const levelOn = async (machines: string[]): Promise<string | undefined> => {
    const [local] = await listed(t, rig({ wsl: NO_WSL, config: configOn(machines), local: { info: { shell: undefined } } }).deps);
    return local?.lacks.find((lack) => lack.url === 'https://gitforwindows.org')?.level;
  };
  assert.deepEqual([await levelOn(['local']), await levelOn(['wsl:A'])], ['blocking', 'optional']);
});

const check = async (t: TestContext, deps: MachineRouteDeps, body?: unknown): Promise<{ status: number; body: unknown }> => {
  const init = body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(`${await serve(t, deps)}/tools/check`, { method: 'POST', ...init });
  return { status: res.status, body: await res.json() };
};
const rowsOf = ({ body }: { body: unknown }): MachineStatus[] => (body as MachinesAnswer).machines;

test('POST /tools/check with no body detects the local machine again, reads the used distros and forgets the gh logins held (#657, #1324)', async (t) => {
  const r = rig({ config: configOn(['wsl:A']) });
  const after: ToolAvailability[] = LOCAL_TOOLS.map((tool) => ({ ...tool, available: true }));
  const detected = createDetected(async () => ({ agents: LOCAL_AGENTS, tools: after }), { agents: LOCAL_AGENTS, tools: LOCAL_TOOLS });
  const answer = await check(t, { ...r.deps, detected });
  assert.equal(answer.status, 200);
  assert.deepEqual(rowsOf(answer).map((m) => [m.id, m.status]), [['local', 'ready'], ['wsl:A', 'ready'], ['wsl:B', 'not_checked'], ['wsl:C', 'stopped']]);
  assert.deepEqual([rowsOf(answer)[0]?.tools, detected.tools()], [after, after]);
  assert.deepEqual([r.reads, r.invalidated.sort()], [['A'], ['local', 'wsl:A']]);
  assert.deepEqual(r.detections, ['detected']);
});

test('GET /machines forgets no gh login (#1324)', async (t) => {
  const r = rig({ config: configOn(['wsl:A']) });
  await answered(t, r.deps);
  assert.deepEqual(r.invalidated, []);
  assert.deepEqual(r.detections, []);
});

test('POST /tools/check naming a running distro no workspace uses reads that one, and the next GET does not (#1324)', async (t) => {
  const r = rig({ config: configOn(['local']) });
  const rows = rowsOf(await check(t, r.deps, { machine: 'wsl:A' }));
  assert.deepEqual([rows[1]?.status, rows[1]?.used, rows[1]?.tools, rows[2]?.status], ['ready', false, TOOLS_24, 'not_checked']);
  assert.deepEqual(r.reads, ['A']);
  assert.equal((await listed(t, r.deps))[1]?.status, 'not_checked');
});

test('POST /tools/check naming a stopped distro is refused as stopped, an unknown machine is not found and one that is no text is refused, with nothing read (#1324)', async (t) => {
  const r = rig({ config: configOn(['wsl:A']) });
  assert.deepEqual(await check(t, r.deps, { machine: 'wsl:C' }), {
    status: 409, body: { error: 'C is stopped: run wsl -d C on Windows', code: 'machine_unavailable', machine: 'wsl:C', reason: 'stopped' },
  });
  assert.deepEqual(await check(t, r.deps, { machine: 'wsl:Gone' }), { status: 404, body: { error: 'Gone (not found)' } });
  assert.deepEqual(await check(t, r.deps, { machine: 'elsewhere' }), { status: 404, body: { error: 'elsewhere (not found)' } });
  assert.deepEqual(await check(t, r.deps, { machine: 7 }), { status: 400, body: { error: 'machine must be a string' } });
  assert.deepEqual([r.built, r.asked, r.reads], [[], [], []]);
});

test('POST /tools/check off win32: local is a plain check, a distro is not found (#1324)', async (t) => {
  const r = rig({ platform: 'darwin', wsl: NO_WSL, config: configOn(['local']) });
  assert.deepEqual(rowsOf(await check(t, r.deps, { machine: 'local' })), [{ ...LOCAL, used: true }]);
  assert.equal((await check(t, r.deps, { machine: 'wsl:A' })).status, 404);
});

const statusOf = (rows: MachineStatus[], id: string): string | undefined => rows.find((m) => m.id === id)?.status;

test('a stopped distro shows what the store holds of it, and is not read (#1314)', async (t) => {
  for (const state of ['node_downloading', 'node_failed']) {
    const r = rig({ config: configOn(['wsl:C']), held: { 'wsl:C': state } });
    assert.equal(statusOf(await listed(t, r.deps), 'wsl:C'), state);
    assert.deepEqual([r.built, r.forgotten], [[], []], 'a listing wakes nothing and forgets nothing');
  }
});

test('a running distro with something held is read, and its tools listed (#1314)', async (t) => {
  const r = rig({ config: configOn(['wsl:B']), held: { 'wsl:B': 'node_downloading' } });
  const row = (await listed(t, r.deps)).find((m) => m.id === 'wsl:B');
  assert.deepEqual([row?.tools, r.reads, r.forgotten], [TOOLS_20, ['B'], []]);
});

test('a check forgets a failure and reads the distro though it is stopped; a running download is left alone (#1314)', async (t) => {
  const failed = rig({ config: configOn(['wsl:C']), held: { 'wsl:C': 'node_failed' } });
  await check(t, failed.deps, { machine: 'wsl:C' });
  assert.deepEqual([failed.forgotten, failed.reads], [['wsl:C'], ['C']]);
  const running = rig({ config: configOn(['wsl:C']), held: { 'wsl:C': 'node_downloading' } });
  const answer = await check(t, running.deps, { machine: 'wsl:C' });
  assert.deepEqual([answer.status, statusOf(rowsOf(answer), 'wsl:C'), running.reads], [200, 'node_downloading', []], 'not refused as stopped');
});

test('a check of one distro tries no other again; one that names none tries every used one (#1314)', async (t) => {
  const given = { config: configOn(['wsl:B', 'wsl:C']), held: { 'wsl:C': 'node_failed' } };
  const one = rig(given);
  await check(t, one.deps, { machine: 'wsl:B' });
  assert.deepEqual([one.forgotten, one.reads], [['wsl:B'], ['B']]);
  const all = rig(given);
  await check(t, all.deps);
  assert.deepEqual([[...all.forgotten].sort(), [...all.reads].sort()], [['wsl:B', 'wsl:C'], ['B', 'C']]);
});

test('what is held of a distro no workspace uses shows only when it is named (#1314)', async (t) => {
  const r = rig({ config: configOn(['local']), held: { 'wsl:C': 'node_downloading', 'wsl:B': 'node_downloading' } });
  const rows = await listed(t, r.deps);
  assert.deepEqual([statusOf(rows, 'wsl:B'), statusOf(rows, 'wsl:C')], ['not_checked', 'stopped']);
  const named = await machinesAnswer(r.deps, { machine: 'wsl:C' });
  assert.deepEqual([statusOf(named.machines, 'wsl:C'), r.invalidated, r.forgotten], ['node_downloading', [], []], 'naming is not a check');
});

test('a job\'s start and end are told with the distro\'s row, though no workspace uses it, and with no check (#1314)', async () => {
  const r = rig({ config: configOn(['local']), held: { 'wsl:C': 'node_downloading' } });
  const events: MachinesEvent[] = [];
  const errors: string[] = [];
  let isClosing = false;
  const tell = nodeTeller({ machines: r.deps, isClosing: () => isClosing, send: (event) => { events.push(event); }, fail: (line) => { errors.push(line); } });
  await tell('wsl:C');
  assert.deepEqual([events[0]?.type, events[0]?.machine, statusOf(events[0]?.machines ?? [], 'wsl:C')], ['machines', 'wsl:C', 'node_downloading']);
  assert.deepEqual([r.forgotten, r.invalidated], [[], []]);
  isClosing = true;
  await tell('wsl:C');
  assert.deepEqual([events.length, errors], [1, []]);
});

test('a read that fails after a job is one log line and no event (#1314)', async () => {
  const r = rig({ config: configOn(['local']) });
  const errors: string[] = [];
  const machines = { ...r.deps, config: () => { throw new Error('no config'); } };
  await nodeTeller({ machines, isClosing: () => false, send: () => assert.fail('no event'), fail: (line) => { errors.push(line); } })('wsl:C');
  assert.deepEqual(errors, ['machines wsl:C: no config']);
});
