import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type LackFacts, lacksOf, neededAgents } from '../src/machine-lacks.js';
import { GIT_FOR_WINDOWS_URL } from '../src/git-for-windows.js';
import { TOOL_PAGES } from '../src/tool-pages.js';
import type { AgentAvailability, AgentId, Config, MachineTool, Stage } from '../src/types.js';

const TOOLS: MachineTool[] = [{ tool: 'git', available: true }, { tool: 'gh', available: true }, { tool: 'glab', available: true }];
const NODE_24: MachineTool = { tool: 'node', available: true, version: 'v24.11.0' };
const AGENTS: AgentAvailability[] = [{ agent: 'claude', available: true }, { agent: 'codex', available: true }, { agent: 'copilot', available: true }];
const LOCAL: LackFacts = { id: 'local', status: 'ready', used: true, tools: TOOLS, agents: AGENTS };
const DISTRO: LackFacts = { id: 'wsl:X', status: 'ready', used: true, tools: [...TOOLS, NODE_24], agents: AGENTS };

const needs = (agents: AgentId[] = [], needsShell = false) => ({ agents: new Set(agents), needsShell });
const without = (tools: readonly MachineTool[] | undefined, name: string): MachineTool[] => (tools ?? []).map((tool) => (tool.tool === name ? { tool: tool.tool, available: false } : tool));
const noAgent = (name: AgentId): AgentAvailability[] => AGENTS.map((a) => (a.agent === name ? { agent: name, available: false } : a));
const short = (facts: LackFacts, n = needs()): string[] => lacksOf(facts, n).map(({ what, kind, level }) => `${what} ${kind} ${level}`);

test('a machine with everything lacks nothing (#1324)', () => {
  assert.deepEqual([lacksOf(LOCAL, needs(['claude'])), lacksOf(DISTRO, needs(['claude']))], [[], []]);
});

test('a Windows with no shell lacks git, once, at Git for Windows\' page: blocking when used, optional otherwise (#1324)', () => {
  const facts = { ...LOCAL, tools: without(TOOLS, 'git') };
  assert.deepEqual(lacksOf(facts, needs([], true)), [{ what: 'git', kind: 'install', level: 'blocking', url: GIT_FOR_WINDOWS_URL }]);
  assert.deepEqual(short({ ...LOCAL, used: false }, needs([], true)), ['git install optional']);
  assert.deepEqual(lacksOf(facts, needs()), [{ what: 'git', kind: 'install', level: 'blocking', url: TOOL_PAGES.git }]);
});

test('a missing node, node 20 and the helper\'s own refusals are lacks of a distro, node 24 is none, and local never lacks node (#1324)', () => {
  const missing = { ...DISTRO, tools: without(DISTRO.tools, 'node') };
  assert.deepEqual(short(missing), ['node install optional']);
  assert.deepEqual(short({ ...missing, used: false }), ['node install optional']);
  assert.deepEqual(short({ ...DISTRO, tools: [...TOOLS, { tool: 'node', available: true, version: 'v20.19.0' }] }), ['node install optional']);
  assert.deepEqual(short({ ...DISTRO, tools: [...TOOLS, { tool: 'node', available: true }] }), [], 'a version that could not be read is not an old one');
  assert.deepEqual(short({ ...LOCAL, status: 'node_missing' }), []);
});

test('an unread machine lacks no tool, but git with no shell and node by its status (#1324)', () => {
  const unread = { id: 'wsl:X', used: true };
  const byStatus = (statuses: string[]): string[][] => statuses.map((status) => short({ ...unread, status }));
  assert.deepEqual(byStatus(['node_missing', 'node_old', 'node_failed']), [['node install blocking'], ['node install blocking'], ['node install blocking']]);
  assert.deepEqual(byStatus(['node_downloading', 'node_needed', 'helper_failed', 'stopped', 'not_checked']), [[], [], [], [], []]);
  assert.deepEqual(short({ id: 'local', status: 'ready', used: true }, needs([], true)), ['git install blocking']);
});

test('a missing agent is blocking when a stage runs it, on a distro as on local (#1324, #1330)', () => {
  for (const facts of [LOCAL, DISTRO]) {
    assert.deepEqual(short({ ...facts, agents: noAgent('claude') }, needs(['claude'])), ['claude install blocking']);
    assert.deepEqual(short({ ...facts, agents: noAgent('claude') }, needs(['codex'])), ['claude install optional']);
    assert.deepEqual(short({ ...facts, agents: noAgent('codex') }, needs(['codex'])), ['codex install blocking']);
    assert.deepEqual(short({ ...facts, used: false, agents: noAgent('codex') }, needs(['codex'])), ['codex install optional']);
  }
});

test('gh, glab and a logged-out gh are optional; a logged-out claude is blocking on a distro whose stages run it, and local lacks no login (#1324)', () => {
  assert.deepEqual(short({ ...DISTRO, tools: without(without(DISTRO.tools, 'gh'), 'glab') }), ['gh install optional', 'glab install optional']);
  const logins = { claude: { loggedIn: false }, gh: { loggedIn: false } };
  assert.deepEqual(short({ ...DISTRO, logins }, needs(['claude'])), ['claude login blocking', 'gh login optional']);
  assert.deepEqual(short({ ...DISTRO, logins }), ['claude login optional', 'gh login optional']);
  assert.deepEqual(short({ ...DISTRO, used: false, logins }, needs(['claude'])), ['claude login optional', 'gh login optional']);
  assert.deepEqual(short({ ...LOCAL, logins }, needs(['claude'])), []);
});

test('the agents needed are those of every flow\'s stages that run one, the default included; an evaluate stage\'s count on local only (#1324)', () => {
  const stages = (...of: Partial<Stage>[]) => ({ name: 'f', stages: of.map((s, i) => ({ name: `s${i}`, ...s })), transitions: [] });
  const evaluate: Partial<Stage> = { action: 'evaluate', reviewers: [{ agent: 'copilot' }], judge: { agent: 'claude' } };
  const config = { defaultAgent: 'codex', comb: { flows: [stages({ prompt: 'do it' }, { agent: 'claude' }), stages(evaluate)] } } as unknown as Config;
  assert.deepEqual([...neededAgents(config, 'wsl:X')], ['codex'], 'a stage with no prompt runs nothing');
  assert.deepEqual([...neededAgents(config, 'local')].sort(), ['claude', 'codex', 'copilot']);
});

test('the Node lack comes second and blocking where the helper needs the distro\'s own, and after glab where the Hive\'s does (#1314)', () => {
  const tools = without(without(DISTRO.tools, 'node'), 'glab');
  const logins = { gh: { loggedIn: false } };
  for (const status of ['ready', 'node_downloading', 'node_needed']) {
    assert.deepEqual(short({ ...DISTRO, status, tools, logins }), ['glab install optional', 'node install optional', 'gh login optional'], status);
  }
  for (const status of ['node_missing', 'node_old', 'node_failed']) {
    assert.deepEqual(short({ ...DISTRO, status, tools, logins }), ['node install blocking', 'glab install optional', 'gh login optional'], status);
  }
});
