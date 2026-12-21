import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { roleFile } from '../src/agents/codex-home.js';
import { copilotPluginDir } from '../src/agents/copilot-plugin.js';
import { createCustomStore } from '../src/custom-store.js';
import { isRefusal } from '../src/custom-versions.js';
import { createPluginRender, pluginRenderPath, type RenderConfig } from '../src/plugin-render.js';
import type { AgentId, TierCells } from '../src/types.js';
import { put, snapshot } from './custom-fixture.js';
import { tempDir } from './temp-dir.js';

// #1131: a subagent's tier, resolved per agent through agentTiers into Claude's .md, Codex's role and Copilot's copy; the key reaches none
const agent = (name: string, ...lines: string[]): string => ['---', `name: ${name}`, `description: ${name}.`, ...lines, '---', `${name} body.`, ''].join('\n');
const SHIPPED: Record<string, string> = {
  '.claude-plugin/plugin.json': '{"name":"hive","version":"0.1.0"}',
  'skills/y/SKILL.md': '---\nname: y\ndescription: Y\n---\nY.\n',
  'agents/cheap.md': agent('cheap', 'tier: cheap'),
  'agents/strong.md': agent('strong', 'tier: strong'),
  'agents/dflt.md': agent('dflt', 'tier: default', 'model: sonnet'),
  'agents/plain.md': agent('plain'),
  'agents/written.md': agent('written', 'model: sonnet'),
};
const CODEX_CHEAP = 'gpt-5-codex-mini';
const TIERS: Record<AgentId, TierCells> = {
  claude: { cheap: 'sonnet', strong: null }, codex: { cheap: CODEX_CHEAP, strong: null }, copilot: { cheap: null, strong: null },
};
const COPILOT_CHEAP: Record<AgentId, TierCells> = { ...TIERS, copilot: { cheap: 'gpt-5-mini', strong: null } };

interface Rig { home: string; repo: string; dir: string; source: string; logs: string[]; write(tiers?: Record<AgentId, TierCells>): Promise<void> }

async function rig(t: TestContext, extra: Record<string, string> = {}): Promise<Rig> {
  const [home, source, codex, repo] = await Promise.all(['home-', 'plugin-', 'codex-', 'repo-'].map((prefix) => tempDir(t, prefix)));
  await put(source, { ...SHIPPED, ...extra });
  const logs: string[] = [];
  const render = createPluginRender({ home, pluginSource: source, log: { error: (line) => logs.push(line) }, env: { CODEX_HOME: codex } });
  const config = (agentTiers: Record<AgentId, TierCells>): RenderConfig =>
    ({ gitlabHosts: [], variables: {}, variableDefinitions: {}, agentTiers, comb: { workspaces: [{ name: 'a', path: repo, variables: {}, fork: null, nestedRepos: [] }] } });
  return { home, repo, dir: pluginRenderPath(home, 'a'), source, logs, write: (tiers = TIERS) => render.write(config(tiers)) };
}

// One agent's three files: the shared folder Claude loads, its Codex role, its Copilot copy
async function files(r: Rig, name: string): Promise<{ claude: string; codex: string; copilot: string }> {
  const paths = [join(r.dir, 'agents', `${name}.md`), roleFile(r.dir, name), join(copilotPluginDir(r.dir), 'agents', `${name}.md`)];
  const [claude, codex, copilot] = await Promise.all(paths.map((path) => readFile(path, 'utf8')));
  return { claude, codex, copilot };
}
const isThere = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

test('a tier: cheap agent gets each agent\'s cheap cell: Claude\'s .md and Codex\'s role name it, a null cell leaves Copilot\'s copy without one; tier reaches none (#1131)', async (t) => {
  const r = await rig(t);
  await r.write();
  const cheap = await files(r, 'cheap');
  assert.equal(cheap.claude, '---\nname: cheap\ndescription: cheap.\nmodel: sonnet\n---\ncheap body.\n');
  assert.match(cheap.codex, new RegExp(`^model = "${CODEX_CHEAP}"$`, 'm'));
  assert.doesNotMatch(cheap.copilot, /^model:/m, 'copilot.cheap is null');
  for (const [where, text] of Object.entries(cheap)) assert.doesNotMatch(text, /tier/, where);
});

test('tier: default, a null cell and no key write no model in any of the three; a file with no key is byte for byte its source (#1131)', async (t) => {
  const r = await rig(t);
  await r.write();
  for (const name of ['dflt', 'strong', 'plain']) {
    const three = await files(r, name);
    assert.doesNotMatch(three.claude, /^model:/m, name);
    assert.doesNotMatch(three.codex, /^model = /m, name);
    assert.doesNotMatch(three.copilot, /^model:/m, name);
  }
  assert.equal((await files(r, 'dflt')).claude, '---\nname: dflt\ndescription: dflt.\n---\ndflt body.\n', 'a tier drops the written model');
  assert.equal((await files(r, 'plain')).claude, SHIPPED['agents/plain.md']);
});

test('without tier:, a written model: stays in Claude\'s .md only, byte for byte, as before (#1131, #1130)', async (t) => {
  const r = await rig(t);
  await r.write();
  const written = await files(r, 'written');
  assert.equal(written.claude, SHIPPED['agents/written.md']);
  assert.doesNotMatch(written.codex, /^model = /m);
  assert.doesNotMatch(written.copilot, /^model:/m);
});

test('a copilot.cheap name reaches Copilot\'s copy as model:, its line before the closing fence (#1131)', async (t) => {
  const r = await rig(t);
  await r.write(COPILOT_CHEAP);
  assert.equal((await files(r, 'cheap')).copilot, '---\nname: cheap\ndescription: cheap.\nmodel: "gpt-5-mini"\n---\ncheap body.\n');
});

test('a skill with tier: fails the render at its line; the previous folder is kept, and Copilot\'s copy as it was (#1131)', async (t) => {
  const r = await rig(t);
  await r.write();
  const [kept, keptCopy] = [await snapshot(r.dir), await snapshot(copilotPluginDir(r.dir))];
  await put(r.source, { 'skills/y/SKILL.md': '---\nname: y\ndescription: Y\ntier: cheap\n---\nY.\n' });
  await r.write(COPILOT_CHEAP);
  assert.deepEqual(await snapshot(r.dir), kept);
  assert.deepEqual(await snapshot(copilotPluginDir(r.dir)), keptCopy, 'the copy keeps the models it had');
  assert.ok(r.logs.includes('plugin render a: skills/y/SKILL.md:4 tier is only for subagents'), r.logs.join('\n'));
});

test('an agent with a tier outside the three is left out, logged at the key\'s line (#1131)', async (t) => {
  const r = await rig(t, { 'agents/bad.md': agent('bad', 'tier: fast') });
  await r.write();
  assert.equal(await isThere(join(r.dir, 'agents', 'bad.md')), false);
  assert.ok(r.logs.includes('plugin render a: agents/bad.md:4 tier must be one of cheap, default, strong'), r.logs.join('\n'));
});

test('a second write with other cells rewrites the three files with the new models (#1131)', async (t) => {
  const r = await rig(t);
  await r.write();
  await r.write({ claude: { cheap: 'haiku', strong: null }, codex: { cheap: 'gpt-5-codex', strong: null }, copilot: { cheap: 'gpt-5-mini', strong: null } });
  const cheap = await files(r, 'cheap');
  assert.match(cheap.claude, /^model: haiku$/m);
  assert.match(cheap.codex, /^model = "gpt-5-codex"$/m);
  assert.match(cheap.copilot, /^model: "gpt-5-mini"$/m);
});

test('a version saved with tier: cheap through the custom store re-renders the workspace\'s .md with Claude\'s cheap model (#1132)', async (t) => {
  const r = await rig(t);
  await r.write();
  let rendered: Promise<void> = Promise.resolve();
  // The server's wiring (src/server.ts, customStore's onChange): every item save re-renders the workspaces that use it
  const store = createCustomStore({ home: r.home, pluginSource: r.source, workspaces: () => [{ name: 'a', path: r.repo }], onChange: () => { rendered = r.write(); }, log: { error: (line) => r.logs.push(line) } });
  const saved = await store.saveFile('hive:plain', null, 'plain.md', agent('plain', 'tier: cheap'));
  assert.ok(!isRefusal(saved), JSON.stringify(saved));
  await rendered;
  assert.equal((await files(r, 'plain')).claude, '---\nname: plain\ndescription: plain.\nmodel: sonnet\n---\nplain body.\n');
});
