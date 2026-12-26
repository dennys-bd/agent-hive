import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import express from 'express';
import { CLAUDE_ALIASES, CLAUDE_VERSIONS } from '../src/agents/claude-models.js';
import { pluginSource } from '../src/hooks-settings.js';
import { askedLaunch, hasSkill, launchRun, pluginSkills, registerLaunchOptionsRoute, specializedAgents } from '../src/launch-options.js';
import { createPluginRender, pluginRenderPath, type PluginRender } from '../src/plugin-render.js';
import { createServer } from '../src/server.js';
import type { TaskRouteDeps } from '../src/server-tasks.js';
import { MESSAGES } from '../src/ui/i18n.js';
import { AGENT_TIERS_DEFAULT, type Exec, type LaunchOptions } from '../src/types.js';
import { put } from './custom-fixture.js';
import { tempHive, withToplevel } from './fakes.js';
import { send, settingsBody, startReviews } from './review-server.js';
import { renderedPlugin } from './rendered-plugin.js';
import { SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// #257: what the new session dialog lists, read each time it opens
const CODEX_MODELS = JSON.stringify({ models: [
  { slug: 'gpt-hidden', display_name: 'GPT hidden', visibility: 'hide' },
  { slug: 'gpt-5.6-terra', display_name: 'GPT-5.6 Terra', visibility: 'list' },
] });
// git answers nothing; `codex debug models` answers `codex()`
const withCodex = (codex: () => string): Exec => async (file) => ({ stdout: file === 'codex' ? codex() : '' });

test('specializedAgents lists the Hive plugin\'s agents as hive:<name>, sorted by file, with the body Codex gets and the tools Claude limits (#257, #416, #758)', async (t) => {
  const agents = specializedAgents(await renderedPlugin(t));
  assert.ok(agents.length > 0);
  assert.ok(agents.every((a) => a.name.startsWith('hive:') && a.description !== '' && a.instructions !== ''));
  assert.deepEqual(agents.find((a) => a.name === 'hive:designer')?.tools, ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'Bash', 'Agent']);
  assert.equal(agents.some((a) => Object.hasOwn(a, 'readOnly')), false, 'readOnly is Codex\'s role file, not the run\'s');
});

test('GET /launch-options lists Claude\'s hand-kept models, Codex\'s in visible-then-hidden order, the plugin\'s agents for both and each agent\'s config args (#257)', async (t) => {
  const { base, home } = await startReviews(t, { exec: withCodex(() => CODEX_MODELS) });
  const { workspaces: _saved, ...rest } = settingsBody('');
  const agentArgs = { claude: ['--permission-mode', 'auto'], codex: ['--sandbox', 'workspace-write'], copilot: [] };
  assert.equal((await send(base, 'POST', '/settings', { ...rest, agentArgs })).status, 200, 'an API save that omits workspaces keeps them');
  const res = await send(base, 'GET', '/launch-options?workspace=hive');
  assert.equal(res.status, 200);
  const options = (await res.json()) as LaunchOptions;
  assert.deepEqual([options.claude.aliases, options.claude.versions], [[...CLAUDE_ALIASES], [...CLAUDE_VERSIONS]]);
  assert.deepEqual([options.codex.aliases, options.codex.versions.map((m) => m.id)], [[], ['gpt-5.6-terra', 'gpt-hidden']]);
  const agents = specializedAgents(pluginRenderPath(home, 'hive')).map(({ name, description }) => ({ name, description }));
  assert.deepEqual([options.claude.specializedAgents, options.codex.specializedAgents], [agents, agents]);
  assert.deepEqual([options.claude.args, options.codex.args], [agentArgs.claude, agentArgs.codex]);
  assert.ok(options.claude.skills.some((s) => s.name === 'plan'), '#710: the workspace\'s skills');
  assert.deepEqual(options.codex.skills, options.claude.skills);
});

test('a codex debug models that fails or prints no JSON gives Codex no models and still answers 200 (#257)', async (t) => {
  for (const codex of [() => { throw new Error('codex: command not found'); }, () => 'Usage: codex debug'] as const) {
    const { base } = await startReviews(t, { exec: withCodex(codex) });
    const res = await send(base, 'GET', '/launch-options?workspace=hive');
    assert.equal(res.status, 200);
    const options = (await res.json()) as LaunchOptions;
    assert.deepEqual(options.codex.versions, []);
    assert.deepEqual(options.claude.versions, [...CLAUDE_VERSIONS]);
  }
});

// #694: every call answers but `codex debug models`, which never settles
const hangsOnModels: Exec = async (file, args) => (file === 'codex' && args[0] === 'debug' ? new Promise<never>(() => undefined) : { stdout: '' });

test('GET /launch-options answers while codex debug models never settles: Claude\'s models, the agents and the skills, Codex with none yet (#694)', { timeout: 10_000 }, async (t) => {
  const { base, home } = await startReviews(t, { exec: hangsOnModels });
  const res = await send(base, 'GET', '/launch-options?workspace=hive');
  assert.equal(res.status, 200);
  const options = (await res.json()) as LaunchOptions;
  assert.deepEqual([options.claude.aliases, options.claude.versions, options.codex.versions], [[...CLAUDE_ALIASES], [...CLAUDE_VERSIONS], []]);
  const agents = specializedAgents(pluginRenderPath(home, 'hive')).map(({ name, description }) => ({ name, description }));
  assert.deepEqual([options.claude.specializedAgents, options.codex.specializedAgents], [agents, agents]);
  assert.ok(options.claude.skills.some((s) => s.name === 'plan'), '#710: the workspace\'s skills');
});

test('Codex\'s models are first read when the Hive boots, not when the server is built: before that the pick knows no workspace (#1334)', async (t) => {
  const { home, repo } = await tempHive(t);
  let reads = 0;
  const exec = withToplevel(withCodex(() => { reads += 1; return CODEX_MODELS; }));
  const server = createServer({ secret: SECRET, home, exec });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  assert.equal(reads, 0);
  assert.equal((await send(base, 'POST', '/settings', settingsBody(repo))).status, 200);
  assert.equal(reads, 1, 'with no dialog open yet');
});

test('launchRun puts the config\'s args before the session\'s, the model, and the agent whole: description, body, tools, model; no picks adds only the config\'s (#257, #758)', () => {
  const designer = { name: 'hive:designer', description: 'Designs.', instructions: 'Design.', tools: ['Read', 'mcp__graphify'], model: 'sonnet' };
  const roles = () => [designer];
  assert.deepEqual(launchRun({ model: 'opus', specializedAgent: 'hive:designer', args: ['--verbose'] }, ['--permission-mode', 'auto'], roles), {
    model: 'opus', extraArgs: ['--permission-mode', 'auto', '--verbose'], specializedAgent: designer,
  });
  assert.deepEqual(launchRun(undefined, ['--permission-mode', 'auto'], roles), { extraArgs: ['--permission-mode', 'auto'] });
  assert.deepEqual(launchRun({ model: '--settings', args: ['ok'] }, [], roles), { extraArgs: ['ok'] }, 'a value out of shape never reaches the argv');
});

test('launchRun refuses an agent the plugin no longer has, or a plugin it cannot read, naming why (#257)', () => {
  const roles = () => [{ name: 'hive:designer', description: 'Designs.', instructions: 'Design.' }];
  assert.deepEqual(launchRun({ specializedAgent: 'hive:gone' }, [], roles), { refusal: 'specialized agent hive:gone is no longer in the Hive plugin' });
  const broken = (): never => { throw new Error('designer.md: no frontmatter between two --- lines'); };
  assert.deepEqual(launchRun({ specializedAgent: 'hive:designer' }, [], broken), { refusal: 'the Hive plugin\'s agents could not be read: designer.md: no frontmatter between two --- lines' });
});

const HELPER = '---\nname: helper\ndescription: Helps.\n---\nHelp.\n';
const EDITED = '---\nname: designer\ndescription: Designs.\n---\nEdited.\n';

// A home whose render delivered a user-created agent (helper) and an edited designer to workspace a only
async function renderedHome(t: TestContext): Promise<{ render: PluginRender; workspaces: { name: string; path: string }[] }> {
  const [home, repo, codex] = await Promise.all(['home-', 'repo-', 'codex-'].map((prefix) => tempDir(t, prefix)));
  await put(join(home, 'custom', 'hive'), {
    'helper/v1/version.json': JSON.stringify({ name: 'v1', from: null, workspaces: ['a'] }),
    'helper/v1/files/helper.md': HELPER,
    'designer/v1/version.json': JSON.stringify({ name: 'v1', from: 'original', workspaces: ['a'] }),
    'designer/v1/files/designer.md': EDITED,
  });
  const workspaces = [{ name: 'a', path: repo, variables: {}, fork: null, nestedRepos: [] }, { name: 'b', path: repo, variables: {}, fork: null, nestedRepos: [] }];
  const render = createPluginRender({ home, pluginSource: pluginSource(), log: { error: () => undefined }, env: { CODEX_HOME: codex } });
  await render.write({ gitlabHosts: [], variables: {}, variableDefinitions: {}, agentTiers: AGENT_TIERS_DEFAULT, comb: { workspaces } });
  return { render, workspaces };
}

test('GET /launch-options?workspace= lists the agents delivered to that workspace; none, or one the config does not have, is 400 (#316, #317)', async (t) => {
  const { render, workspaces } = await renderedHome(t);
  const app = express();
  registerLaunchOptionsRoute(app, {
    requireLive: (() => ({ runtime: { config: { agentArgs: { claude: [], codex: [], copilot: [] }, comb: { workspaces } } } })) as unknown as TaskRouteDeps['requireLive'],
    codexModels: { list: () => [{ id: 'gpt-x' }] },
    language: () => 'en',
    plugin: render,
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const names = async (query: string): Promise<string[]> =>
    ((await (await fetch(`${base}/launch-options${query}`)).json()) as LaunchOptions).claude.specializedAgents.map((a) => a.name);
  assert.ok((await names('?workspace=a')).includes('hive:helper'));
  const listed = await names('?workspace=b');
  assert.equal(listed.includes('hive:helper'), false);
  assert.ok(listed.includes('hive:designer'));
  assert.deepEqual(((await (await fetch(`${base}/launch-options?workspace=a`)).json()) as LaunchOptions).codex.versions, [{ id: 'gpt-x' }], 'what the cache holds (#1334)');
  for (const query of ['', '?workspace=gone']) {
    const res = await fetch(`${base}/launch-options${query}`);
    assert.deepEqual([res.status, await res.json()], [400, { error: MESSAGES.en['launch.refused.workspace'] }], query);
  }
});

test('launchRun over a workspace folder\'s agents gives Codex the delivered body of an edited agent; another workspace gets the shipped one (#316)', async (t) => {
  const { render } = await renderedHome(t);
  const edited = launchRun({ specializedAgent: 'hive:designer' }, [], () => specializedAgents(render.dir('a')));
  assert.deepEqual('refusal' in edited ? edited : edited.specializedAgent, { name: 'hive:designer', description: 'Designs.', instructions: 'Edited.\n' });
  const shipped = launchRun({ specializedAgent: 'hive:designer' }, [], () => specializedAgents(render.dir('b')));
  assert.notEqual('refusal' in shipped ? undefined : shipped.specializedAgent?.instructions, 'Edited.\n');
});

test('pluginSkills lists a rendered folder\'s skills by bare name, sorted, with their header\'s description; hasSkill answers one by name (#710)', async (t) => {
  const { render } = await renderedHome(t);
  const skills = pluginSkills(render.dir('a'));
  assert.ok(skills.some((s) => s.name === 'plan' && s.description.startsWith('Plan stage for one task: read the task')));
  assert.deepEqual(skills.map((s) => s.name), [...skills.map((s) => s.name)].sort());
  assert.deepEqual([hasSkill(render.dir('a'), 'plan'), hasSkill(render.dir('a'), 'gone'), hasSkill(render.dir('a'), '../agents')], [true, false, false]);
});

test('the open route refuses a bare Claude alias on a copilot session with copilot\'s own message and takes a claude- id; codex keeps its key (#873)', () => {
  const pluginDir = (): string => assert.fail('no specialized agent asked: the plugin is not read');
  for (const language of ['en', 'pt'] as const) {
    assert.deepEqual(askedLaunch({ model: 'sonnet' }, 'copilot', language, pluginDir), { status: 400, message: MESSAGES[language]['launch.refused.copilotModel'] });
    assert.deepEqual(askedLaunch({ model: 'claude-sonnet-5.5' }, 'codex', language, pluginDir), { status: 400, message: MESSAGES[language]['launch.refused.codexModel'] });
  }
  assert.deepEqual(askedLaunch({ model: 'claude-sonnet-5.5' }, 'copilot', 'en', pluginDir), { launch: { model: 'claude-sonnet-5.5' } });
  assert.equal(MESSAGES.en['launch.refused.copilotModel'], '"model" is another agent\'s model alias; a copilot session needs a Copilot model id');
  assert.doesNotMatch(MESSAGES.pt['launch.refused.copilotModel'], /\brod(ar|ando)\b/);
});

test('a copilot session takes any Copilot model id, a claude- id and auto included, and every hive: agent the plugin lists (#876)', async (t) => {
  const dir = await renderedPlugin(t);
  const names = specializedAgents(dir).map((a) => a.name);
  assert.ok(names.length > 0);
  for (const model of ['claude-sonnet-5.5', 'gpt-6-sol', 'auto']) assert.deepEqual(askedLaunch({ model }, 'copilot', 'en', () => dir), { launch: { model } }, model);
  for (const specializedAgent of names) assert.deepEqual(askedLaunch({ specializedAgent }, 'copilot', 'en', () => dir), { launch: { specializedAgent } }, specializedAgent);
});
