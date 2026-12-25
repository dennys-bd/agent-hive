import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS, agentOf, agentRefusal, agentsOnPath, defaultModel, detectAgents, disabledRefusal, isAvailable, knownAgent, liveDefaultAgent, ranAgent, runModel, savedAgent, stageAgentIn, stageModelFor, withDefaultModel } from '../src/agents.js';
import { runners } from '../src/agents/registry.js';
import { AGENT_IDS, DEFAULT_AGENT, type AgentId, type Exec } from '../src/types.js';
import { agentCommand, agentDirs } from '../src/agents/command.js';
import { resumeOf } from '../src/shim.js';
import { fakeMachine, HOST_PATHS } from './fake-machine.js';

const REFUSAL = 'agent claude is not on PATH: install it, then restart the Hive';

test('detectAgents asks the machine it is given: an exec that fails for codex answers Codex unavailable, the others found (#161)', async () => {
  const machine = fakeMachine({
    exec: async (file) => {
      if (file === 'codex') throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' });
      return { stdout: '1.0.0' };
    },
  });
  assert.deepEqual(await detectAgents(machine), [{ agent: 'claude', available: true, version: '1.0.0' }, { agent: 'codex', available: false }, { agent: 'copilot', available: true, version: '1.0.0' }]);
});

test('detectAgents runs `<command> --version` once per agent, in AGENT_IDS order: a resolved exec is available, a rejected one is not (#516)', async () => {
  const calls: string[][] = [];
  const found: Exec = async (file, args) => {
    calls.push([file, ...args]);
    return { stdout: '1.0.0' };
  };
  assert.deepEqual(await detectAgents({ exec: found }), AGENT_IDS.map((agent) => ({ agent, available: true, version: '1.0.0' })));
  assert.deepEqual(calls, AGENT_IDS.map((id) => [AGENTS[id].command, '--version']));

  const missing: Exec = async () => {
    throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
  };
  assert.deepEqual(await detectAgents({ exec: missing }), AGENT_IDS.map((agent) => ({ agent, available: false })));
});

// A fake disk: the files it names are executable and nothing else is; every file asked is recorded
function pathDisk(files: readonly string[]): { asked: string[]; isExecutable(file: string): boolean } {
  const asked: string[] = [];
  return { asked, isExecutable: (file) => { asked.push(file); return files.includes(file); } };
}
const foundOf = (answer: readonly { agent: AgentId; available: boolean }[]): AgentId[] => answer.filter((a) => a.available).map((a) => a.agent);

test('agentsOnPath answers every agent in AGENT_IDS order, each under its exact name: a dir holding only claude.exe has no claude (#941)', () => {
  const { isExecutable } = pathDisk(['/opt/win/claude.exe', '/usr/bin/codex']);
  assert.deepEqual(agentsOnPath({ path: '/opt/win:/usr/bin', home: '/home/u', isExecutable }), [
    { agent: 'claude', available: false }, { agent: 'codex', available: true }, { agent: 'copilot', available: false },
  ]);
});

test('agentsOnPath looks in <home>/.local/bin after PATH: ~/.local/bin/claude makes claude available (#941)', () => {
  const { asked, isExecutable } = pathDisk(['/home/u/.local/bin/claude']);
  assert.deepEqual(foundOf(agentsOnPath({ path: '/usr/bin', home: '/home/u', isExecutable })), ['claude']);
  assert.deepEqual(asked.filter((file) => file.endsWith('/claude')), ['/usr/bin/claude', '/home/u/.local/bin/claude']);
});

test('agentsOnPath skips a Windows drive WSL appended (/mnt/<letter>/…) and a relative entry (empty, ., bin), never a /mnt dir with a longer name (#941)', () => {
  const { asked, isExecutable } = pathDisk(['/mnt/c/Users/u/AppData/Roaming/npm/claude', '/mnt/data/bin/codex']);
  const path = '/mnt/c/Users/u/AppData/Roaming/npm::.:bin:/mnt/D/tools:/mnt/data/bin';
  assert.deepEqual(foundOf(agentsOnPath({ path, home: '/home/u', isExecutable })), ['codex']);
  assert.deepEqual(asked.filter((file) => file.endsWith('/claude')), ['/mnt/data/bin/claude', '/home/u/.local/bin/claude']);
});

test("agentOf answers the stage's own agent, else the config's default (#516)", () => {
  assert.equal(agentOf({ agent: 'claude' }, { defaultAgent: 'claude' }), 'claude');
  assert.equal(agentOf({}, { defaultAgent: 'claude' }), 'claude');
  assert.equal(DEFAULT_AGENT, 'claude');
});

const ON = { claude: true, codex: true, copilot: true } as const;

test('agentRefusal passes an available, enabled agent; names one off PATH or never detected first, then a disabled one (#516, #482)', () => {
  assert.equal(agentRefusal('claude', [{ agent: 'claude', available: true }], ON), undefined);
  assert.equal(agentRefusal('claude', [{ agent: 'claude', available: false }], ON), REFUSAL);
  assert.equal(agentRefusal('claude', [], { ...ON, claude: false }), REFUSAL, 'PATH first');
  assert.equal(agentRefusal('codex', [{ agent: 'codex', available: true }], { ...ON, codex: false }), 'agent codex is disabled: enable it in Settings › execution › agents');
  assert.equal(disabledRefusal('codex', ON), undefined);
});

test('runModel: a pick, else the stage\'s own on the stage\'s agent, else the agent\'s default model, else none; a stage of another agent skips to the default (#290, #482)', () => {
  const config = { defaultAgent: 'claude' as const, agentModels: { claude: 'opus', codex: null, copilot: null } };
  const build = { model: 'sonnet' };
  assert.equal(runModel('haiku', build, 'claude', config), 'haiku');
  assert.equal(runModel(undefined, build, 'claude', config), 'sonnet');
  assert.equal(runModel(undefined, {}, 'claude', config), 'opus');
  assert.equal(runModel(undefined, { model: 'gpt-5.6-terra', agent: 'codex' }, 'claude', config), 'opus', 'a codex stage\'s model is no claude name');
  assert.equal(runModel(undefined, {}, 'codex', config), undefined, 'no default: no model flag');
  assert.equal(stageModelFor(build, 'codex', 'claude'), undefined);
  assert.equal(defaultModel(config, 'codex'), undefined);
});

test('withDefaultModel fills an absent model with the agent\'s default and keeps a named one or none (#482)', () => {
  const config = { agentModels: { claude: 'opus', codex: null, copilot: null } };
  assert.deepEqual(withDefaultModel({ agent: 'claude' as const, prompt: 'p' }, config), { agent: 'claude', prompt: 'p', model: 'opus' });
  assert.deepEqual(withDefaultModel({ agent: 'claude' as const, model: 'haiku' }, config), { agent: 'claude', model: 'haiku' });
  assert.deepEqual(withDefaultModel({ agent: 'codex' as const }, config), { agent: 'codex' });
});

test('every agent has a probe command, a label and its subcommands; Claude\'s protocol file rides --append-system-prompt-file (#516, #167, #924)', () => {
  for (const id of AGENT_IDS) {
    assert.ok(AGENTS[id].command.length > 0, id);
    assert.ok(AGENTS[id].label.length > 0, id);
    assert.ok(AGENTS[id].subcommands.length > 0, id);
  }
  const argv = runners.claude.launch({ ptyId: 'W1', cwd: '/wt', port: 4242, paths: HOST_PATHS, runDir: '/r', withHive: true, external: [], hooksPath: '/h', pluginDir: '/p', protocolPath: '/s.md', extraArgs: [] });
  assert.deepEqual(argv.at(-1), ['--append-system-prompt-file', '/s.md'], 'appends to Claude Code\'s own system prompt, in interactive runs and with --resume');
});

// #925: AGENT_IDS holds only claude until 3.1; these helpers only pass ids through, so a second one is a cast
const OTHER = 'other' as AgentId;

test('knownAgent keeps an id AGENT_IDS has; savedAgent reads anything else as claude, what every run before #925 ran (#925)', () => {
  assert.equal(knownAgent('claude'), 'claude');
  for (const value of [undefined, null, 7, '', 'gpt']) {
    assert.equal(knownAgent(value), undefined, String(value));
    assert.equal(savedAgent(value), 'claude', String(value));
  }
});

test('ranAgent is a run\'s own agent, claude on a literal built without one; the live default is the state\'s; a stage\'s own wins (#925)', () => {
  assert.equal(ranAgent({ agent: OTHER }), OTHER);
  assert.equal(ranAgent({}), 'claude');
  assert.equal(liveDefaultAgent({ defaultAgent: OTHER }), OTHER);
  assert.equal(liveDefaultAgent({}), DEFAULT_AGENT);
  assert.equal(stageAgentIn({ defaultAgent: OTHER }, {}), OTHER);
  assert.equal(stageAgentIn({ defaultAgent: OTHER }, { agent: 'claude' }), 'claude');
});

test('claude reports plan limits: the header offers their refresh (#925)', () => {
  assert.equal(AGENTS.claude.planLimits, true);
});

test('codex runs as `codex`, reports plan limits (#929) and cannot choose its session id; claude can (#927)', () => {
  assert.deepEqual(AGENT_IDS, ['claude', 'codex', 'copilot']);
  assert.deepEqual([AGENTS.codex.label, AGENTS.codex.command, AGENTS.codex.planLimits, AGENTS.codex.canChooseSessionId], ['Codex', 'codex', true, false]);
  assert.equal(AGENTS.claude.canChooseSessionId, true);
  assert.ok(AGENTS.codex.subcommands.includes('exec'));
  assert.ok(AGENTS.codex.subcommands.includes('fork') && !AGENTS.codex.subcommands.includes('resume'), 'fork runs as typed; resume registers (#932, #347)');
  assert.deepEqual(AGENTS.codex.shimFlags, ['-h', '--help', '-V', '--version'], 'no -c: Codex\'s is a config override, not continue (#932)');
  assert.deepEqual(AGENTS.claude.shimFlags, ['-p', '--print', '-h', '--help', '-v', '--version'], 'no resume flag: a resume registers (#347)');
  assert.deepEqual([AGENTS.claude.resumesAnyFolder, AGENTS.codex.resumesAnyFolder], [false, true], 'Codex resumes a rollout of any folder (#347)');
});

test('isAvailable is true only for an agent boot found; one it never checked is not (#931)', () => {
  const found = [{ agent: 'claude' as const, available: true }, { agent: 'codex' as const, available: false }];
  assert.deepEqual([isAvailable('claude', found), isAvailable('codex', found), isAvailable('codex', [])], [true, false, false]);
});

// A Windows file system of the given files, case-insensitive as NTFS is
const winFs = (...files: string[]) => {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return (file: string): boolean => set.has(file.toLowerCase());
};
const WIN_ENV = { USERPROFILE: 'C:\\Users\\u', Path: 'C:\\npm', PATHEXT: '.COM;.EXE;.BAT;.CMD' };

test('agentDirs: on win32 claude is looked up first in <USERPROFILE>\\.local\\bin; no USERPROFILE, any other name, darwin and linux get none (#633)', () => {
  assert.deepEqual(agentDirs('claude', 'win32', WIN_ENV), ['C:\\Users\\u\\.local\\bin']);
  assert.deepEqual(agentDirs('claude', 'win32', { userprofile: 'C:\\Users\\u' }), ['C:\\Users\\u\\.local\\bin'], 'Windows env names are case-insensitive');
  assert.deepEqual(agentDirs('claude', 'win32', {}), [], 'no USERPROFILE: no folder');
  for (const name of ['codex', 'gh', 'git']) assert.deepEqual(agentDirs(name, 'win32', WIN_ENV), [], name);
  for (const platform of ['darwin', 'linux'] as const) assert.deepEqual(agentDirs('claude', platform, WIN_ENV), [], platform);
});

test('agentCommand: on win32 an .exe gives its full path; a .cmd or a name found nowhere keeps the bare name for sh.exe; darwin and linux always the bare name (#633)', () => {
  const isFile = winFs('C:\\Users\\u\\.local\\bin\\claude.exe', 'C:\\npm\\codex.cmd', 'C:\\npm\\codex');
  assert.equal(agentCommand('claude', 'win32', WIN_ENV, isFile), 'C:\\Users\\u\\.local\\bin\\claude.exe');
  assert.equal(agentCommand('codex', 'win32', WIN_ENV, isFile), 'codex', 'a .cmd: sh.exe runs the sh shim npm put beside it');
  assert.equal(agentCommand('claude', 'win32', WIN_ENV, winFs()), 'claude', 'found nowhere: left to sh.exe\'s own PATH lookup');
  assert.equal(agentCommand('codex', 'win32', { ...WIN_ENV, Path: 'C:\\tools' }, winFs('C:\\tools\\codex.exe')), 'C:\\tools\\codex.exe', 'Codex through PATH only');
  for (const platform of ['darwin', 'linux'] as const) {
    assert.equal(agentCommand('claude', platform, WIN_ENV, () => assert.fail('no lookup off win32')), 'claude', platform);
  }
});

test('copilot runs as `copilot`, chooses its session id, resumes any folder and reads its plan limits (#879); its shim passes its commands and its no-conversation flags (#873)', () => {
  const { copilot } = AGENTS;
  assert.deepEqual([copilot.label, copilot.command, copilot.canChooseSessionId, copilot.resumesAnyFolder, copilot.planLimits], ['Copilot', 'copilot', true, true, true]);
  assert.deepEqual(copilot.subcommands, ['app', 'login', 'help', 'init', 'config', 'update', 'version', 'workflow', 'sessions', 'memories', 'plugin', 'mcp', 'skill', 'instruction', 'lsp', 'sandbox', 'completion']);
  assert.deepEqual(copilot.shimFlags, ['-p', '--prompt', '--acp', '--connect', '--connect=*', '-h', '--help', '-v', '--version']);
  assert.deepEqual(resumeOf('copilot', ['--resume', '01a12d45-1dff-7000-8000-000000000001']), { kind: 'resume', sessionId: '01a12d45-1dff-7000-8000-000000000001' }, 'the reader is node 4 (#876)');
});

test('boot reports copilot unavailable when `copilot --version` fails, the others still found (#873)', async () => {
  const exec: Exec = async (file) => {
    if (file === 'copilot') throw Object.assign(new Error('spawn copilot ENOENT'), { code: 'ENOENT' });
    return { stdout: '1.0.0' };
  };
  assert.deepEqual(await detectAgents({ exec }), [{ agent: 'claude', available: true, version: '1.0.0' }, { agent: 'codex', available: true, version: '1.0.0' }, { agent: 'copilot', available: false }]);
});
