import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ALL_AGENTS } from '../src/agents.js';
import { type ExecOptions, type Machine, MachineError, type MachineExec, type MachineFs } from '../src/machine.js';
import { unavailableMachine } from '../src/machines.js';
import type { AgentAvailability, Exec } from '../src/types.js';
import {
  AGENT_LOGGED_OUT, AGENT_UNAVAILABLE, AUTH_TIMEOUT_MS, type AgentCheck, agentCheck, agentOnMachine, distroStatus, type LoginChecks, localStatus, loginOf,
  codexLoginOf, runRefusal, type VersionedMachine,
} from '../src/wsl/distro-status.js';
import type { DistroTools } from '../src/wsl/distro-tools.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';

const EN: AgentCheck = { language: 'en', skipClaudeLogin: false, skipCopilotLogin: false };
const NO_CODEX: AgentAvailability[] = [{ agent: 'claude', available: true }, { agent: 'codex', available: false }, { agent: 'copilot', available: true }];
const LOGGED_OUT = 'agent claude is not logged in on wsl:X: run claude inside the distro and log in';
const FOLDER = '/home/u/site'; // missing on every lane: a stat that fails only as missing refuses nothing

type Auth = 'in' | 'out' | 'bad';
// wsl:X with every agent on its PATH: claude auth status answers as `auth` says (out: exit 1 with its JSON, as the spike measured), anything
// else with nothing. `calls`: every file it ran
function distro(auth: Auth, calls: string[] = []): Machine {
  const exec: Exec = async (file) => {
    calls.push(file);
    if (file !== 'claude') return { stdout: '' };
    if (auth === 'in') return { stdout: '{"loggedIn": true, "authMethod": "claude.ai"}' };
    if (auth === 'bad') return { stdout: 'not json' };
    throw Object.assign(new Error('Command failed: claude auth status'), { code: 1, stdout: '{"loggedIn": false}' });
  };
  return fakeWsl('X', { agents: ALL_AGENTS, exec });
}

// An exec that keeps each call's options and answers as `answer` does
const recording = (answer: MachineExec, seen: (ExecOptions | undefined)[]): Pick<Machine, 'exec'> => ({
  exec: (file, args, opts) => {
    seen.push(opts);
    return answer(file, args, opts);
  },
});

test('loginOf: exit 0 with loggedIn true is logged in; exit 1, output that is not its JSON, loggedIn false and a timeout are logged out; the call carries AUTH_TIMEOUT_MS (#946)', async () => {
  assert.equal(await loginOf(distro('in')), true);
  assert.equal(await loginOf(distro('out')), false);
  assert.equal(await loginOf(distro('bad')), false);
  assert.equal(await loginOf({ exec: async () => ({ stdout: '{"loggedIn": false}' }) }), false, 'exit 0 that says logged out');
  const seen: (ExecOptions | undefined)[] = [];
  const timedOut = recording(async () => { throw new MachineError('claude auth status timed out', { killed: true }); }, seen);
  assert.equal(await loginOf(timedOut), false);
  assert.deepEqual(seen, [{ timeout: AUTH_TIMEOUT_MS }]);
});

test('agentOnMachine on a distro: an agent its PATH lacks is agent_unavailable, a logged-out claude agent_logged_out, each naming the agent and the machine; a logged-in claude runs (#946, #1330)', async () => {
  assert.deepEqual(await agentOnMachine('codex', fakeWsl('X', { agents: NO_CODEX }), EN), { message: 'agent codex is not available on wsl:X', code: AGENT_UNAVAILABLE, agent: 'codex', machine: 'wsl:X' });
  assert.deepEqual(await agentOnMachine('claude', distro('out'), EN), { message: LOGGED_OUT, code: AGENT_LOGGED_OUT, agent: 'claude', machine: 'wsl:X' });
  assert.equal((await agentOnMachine('claude', distro('out'), { ...EN, language: 'pt' }))?.message, 'o agente claude não está logado em wsl:X: rode claude dentro da distro e faça login');
  assert.equal(await agentOnMachine('claude', distro('in'), EN), undefined);
});

// wsl:X whose gh prints a token, or fails as a logged-out one (and one that is not installed) does. `calls`: every command it ran
function ghDistro(auth: 'in' | 'out', calls: string[] = []): Machine {
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args].join(' '));
    if (auth === 'in') return { stdout: `test-${randomUUID()}\n` };
    throw Object.assign(new Error('Command failed: gh auth token, path /home/u/.config/gh'), { code: 1 });
  };
  return fakeWsl('X', { agents: ALL_AGENTS, exec });
}

test('copilot on a distro whose gh has no login is refused with words of its own, in both languages; with one it runs, on one question to gh (#1332)', async () => {
  const message = 'copilot uses gh\'s login on wsl:X, and there is none: run gh auth login inside the distro, or choose an account for copilot in Settings';
  assert.deepEqual(await agentOnMachine('copilot', ghDistro('out'), EN), { message, code: AGENT_LOGGED_OUT, agent: 'copilot', machine: 'wsl:X' });
  assert.equal((await agentOnMachine('copilot', ghDistro('out'), { ...EN, language: 'pt' }))?.message,
    'o copilot usa o login do gh em wsl:X, e não há nenhum: rode gh auth login dentro da distro, ou escolha uma conta para o copilot na configuração');
  const calls: string[] = [];
  assert.equal(await agentOnMachine('copilot', ghDistro('in', calls), EN), undefined);
  assert.deepEqual(calls, ['gh auth token --hostname github.com']);
});

test('gh is not asked with a Copilot account chosen, nor for claude, nor on the local machine; a chosen Claude account does not skip it (#1332)', async () => {
  const calls: string[] = [];
  const chosen = agentCheck({ accounts: { copilot: 'octo' } }, 'en');
  assert.equal(await agentOnMachine('copilot', ghDistro('out', calls), chosen), undefined);
  const claudeCalls: string[] = [];
  assert.equal(await agentOnMachine('claude', distro('in', claudeCalls), EN), undefined);
  const local = fakeMachine({ agents: ALL_AGENTS, exec: async (file) => { calls.push(file); return { stdout: '' }; } });
  assert.equal(await agentOnMachine('copilot', local, EN), undefined);
  assert.deepEqual([calls, claudeCalls], [[], ['claude']]);
  assert.equal((await agentOnMachine('copilot', ghDistro('out'), agentCheck({ accounts: { claude: 'work' } }, 'en')))?.code, AGENT_LOGGED_OUT);
});

const CODEX_CONFIG = '/home/u/.codex/config.toml';
const NOT_THERE = new MachineError('ENOENT config.toml', { code: 'ENOENT' });
// wsl:X whose `codex login status` answers as `auth` says; `config`: its config.toml's text, or what reading it fails with
function codexDistro(auth: 'in' | 'out' | 'hangs', config: string | Error = NOT_THERE, calls: string[] = []): Machine {
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args].join(' '));
    if (auth === 'in') return { stdout: '' };
    throw Object.assign(new Error('Command failed: codex login status'), auth === 'out' ? { code: 1, stdout: '' } : { killed: true });
  };
  const readFile = async (path: string): Promise<string> => {
    assert.equal(path, CODEX_CONFIG);
    if (typeof config !== 'string') throw config;
    return config;
  };
  return fakeWsl('X', { agents: ALL_AGENTS, env: {}, exec, fs: { readFile: readFile as unknown as MachineFs['readFile'] }, info: { platform: 'linux', homedir: '/home/u' } });
}

test('a logged-out codex on a distro is agent_logged_out, naming it and the machine, in both languages; a logged-in one runs (#1331)', async () => {
  const message = 'agent codex is not logged in on wsl:X: run codex inside the distro and log in';
  assert.deepEqual(await agentOnMachine('codex', codexDistro('out'), EN), { message, code: AGENT_LOGGED_OUT, agent: 'codex', machine: 'wsl:X' });
  assert.equal((await agentOnMachine('codex', codexDistro('out'), { ...EN, language: 'pt' }))?.message, 'o agente codex não está logado em wsl:X: rode codex dentro da distro e faça login');
  const calls: string[] = [];
  assert.equal(await agentOnMachine('codex', codexDistro('in', NOT_THERE, calls), EN), undefined);
  assert.deepEqual(calls, ['codex login status']);
});

test('a chosen Claude account says nothing of codex\'s login, and claude\'s start never asks codex\'s (#1331)', async () => {
  const chosen = agentCheck({ accounts: { claude: 'work' } }, 'en');
  assert.equal((await agentOnMachine('codex', codexDistro('out'), chosen))?.code, AGENT_LOGGED_OUT);
  const calls: string[] = [];
  assert.equal(await agentOnMachine('claude', distro('in', calls), EN), undefined);
  assert.deepEqual(calls, ['claude']);
});

test('a codex with a model provider of the user\'s own needs no login; openai\'s, a commented line, no file or one over the cap still do (#1331)', async () => {
  const tooLarge = new MachineError('too large', { code: MachineError.TOO_LARGE });
  const cases: [string | Error, boolean][] = [
    ['model = "m"\nmodel_provider = "corp"\n', true], ['[profiles.work]\n  model_provider=\'corp\'\n', true], ['model_provider = "openai"\r\n', false],
    ['# model_provider = "corp"\n', false], ['model = "m"\n', false], [NOT_THERE, false], [tooLarge, false],
  ];
  for (const auth of ['out', 'hangs'] as const) {
    for (const [config, isIn] of cases) assert.equal(await codexLoginOf(codexDistro(auth, config)), isIn, `${auth}: ${String(config)}`);
  }
});

test('codex\'s login check carries AUTH_TIMEOUT_MS (#1331)', async () => {
  const seen: (ExecOptions | undefined)[] = [];
  const machine = codexDistro('in');
  assert.equal(await codexLoginOf({ ...machine, ...recording(async () => ({ stdout: '' }), seen) }), true);
  assert.deepEqual(seen, [{ timeout: AUTH_TIMEOUT_MS }]);
});

test('agentOnMachine asks no login when a Claude account is selected, nor on local, where a missing agent keeps the not-on-PATH words (#946)', async () => {
  const calls: string[] = [];
  assert.equal(await agentOnMachine('claude', distro('out', calls), agentCheck({ accounts: { claude: 'work' } }, 'en')), undefined);
  assert.deepEqual(calls, [], 'no claude auth status ran');
  const onHost: string[] = [];
  const local = fakeMachine({ agents: [{ agent: 'claude', available: false }, { agent: 'codex', available: true }], exec: async (file) => { onHost.push(file); return { stdout: '' }; } });
  assert.deepEqual(await agentOnMachine('claude', local, EN), { message: 'agent claude is not on PATH: install it, then restart the Hive', code: AGENT_UNAVAILABLE, agent: 'claude', machine: 'local' });
  assert.equal(await agentOnMachine('codex', local, EN), undefined);
  assert.deepEqual(onHost, [], 'local has no login check');
  assert.deepEqual(agentCheck({ accounts: {} }, 'pt'), { language: 'pt', skipClaudeLogin: false, skipCopilotLogin: false });
});

const CHECKS: LoginChecks = { skipClaude: false, skipGh: false, gh: { token: async () => 'a-token', login: async () => 'bia' } };
const READ: DistroTools = { path: '/usr/bin', tools: [{ tool: 'gh', available: true }], agents: [{ agent: 'claude', available: true, version: '2.1.334' }, { agent: 'codex', available: true }, { agent: 'copilot', available: false }] };

test('distroStatus: a ready distro has the read\'s tools and agents, and its logins; it reads after the helper answered (#1324)', async () => {
  const order: string[] = [];
  const base = distro('in');
  const ready: VersionedMachine = {
    ...base, wslVersion: () => 2, fs: { ...base.fs, stat: ((path: string) => { order.push('helper'); return base.fs.stat(path); }) as Machine['fs']['stat'] },
    readTools: async () => { order.push('read'); return READ; },
  };
  assert.deepEqual(await distroStatus(ready, CHECKS), {
    id: 'wsl:X', status: 'ready', wslVersion: 2, tools: READ.tools, agents: READ.agents, logins: { claude: { loggedIn: true }, gh: { loggedIn: true, account: 'bia' } },
  });
  assert.deepEqual(order, ['helper', 'read']);
});

test('distroStatus: a distro whose helper cannot start has its reason, what the read found and no logins; with no read, the reason alone (#946, #1324)', async () => {
  const broken = unavailableMachine('wsl:B', 'node_missing');
  assert.deepEqual(await distroStatus({ ...broken, readTools: async () => READ }, CHECKS), { id: 'wsl:B', status: 'node_missing', wslVersion: null, tools: READ.tools, agents: READ.agents });
  assert.deepEqual(await distroStatus(broken, CHECKS), { id: 'wsl:B', status: 'node_missing', wslVersion: null });
});

test('a login is asked only of a CLI that is there and with no account chosen (#946, #1324)', async () => {
  const calls: string[] = [];
  const machine: VersionedMachine = { ...distro('out', calls), readTools: async () => ({ ...READ, tools: [{ tool: 'gh', available: false }] }) };
  assert.deepEqual((await distroStatus(machine, { ...CHECKS, skipClaude: true })).logins, {});
  assert.deepEqual(calls, []);
  assert.deepEqual((await distroStatus(machine, CHECKS)).logins, { claude: { loggedIn: false } });
});

test('localStatus: the tools it is given, the machine\'s agents and the same two logins (#1324)', async () => {
  const agents: AgentAvailability[] = [{ agent: 'claude', available: true }];
  const local = fakeMachine({ agents, exec: async () => ({ stdout: '{"loggedIn": false}' }) });
  const tools = [{ tool: 'gh' as const, available: true }];
  const noToken = { token: async (): Promise<string> => { throw new Error('no token'); }, login: async () => '' };
  assert.deepEqual(await localStatus(local, tools, { ...CHECKS, gh: noToken }), {
    id: 'local', status: 'ready', tools, agents, logins: { claude: { loggedIn: false }, gh: { loggedIn: false } },
  });
});

test('runRefusal: a machine that cannot run refuses with its line before any agent check; a reachable one with its agent check (#946, #1320)', async () => {
  const place = { folder: FOLDER, workspace: 'site', ...EN };
  assert.equal(await runRefusal('claude', { machine: unavailableMachine('wsl:B', 'node_missing'), ...place }), 'Node 24 or later is missing in B, where site runs');
  assert.equal(await runRefusal('claude', { machine: fakeMachine({ info: { shell: undefined } }), ...place }), 'site needs Git for Windows: https://gitforwindows.org');
  assert.equal(await runRefusal('codex', { machine: fakeWsl('X', { agents: NO_CODEX }), ...place }), 'agent codex is not available on wsl:X');
  assert.equal(await runRefusal('claude', { machine: distro('in'), ...place }), undefined);
});

test('distroStatus: a ready distro whose helper runs on the Hive\'s Node says which version (#1314)', async () => {
  const machine = distro('in');
  assert.equal((await distroStatus({ ...machine, hiveNode: () => '24.22.3' }, CHECKS)).hiveNode, '24.22.3');
  assert.ok(!('hiveNode' in (await distroStatus({ ...machine, hiveNode: () => undefined }, CHECKS))));
});
