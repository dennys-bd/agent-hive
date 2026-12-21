import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { marketplaceName, pluginCacheDir, rolesDir } from '../src/agents/codex-home.js';
import { copilotPluginDir } from '../src/agents/copilot-plugin.js';
import { HIVE_VARIABLES_FILE } from '../src/hive-variables.js';
import { listFiles } from '../src/item-sources.js';
import { pluginSource } from '../src/hooks-settings.js';
import { deliveredName, hasCapabilities, hasDeclarations, NO_BUILT_INS, parseTemplate, renderTemplate, toolsLine } from '../src/template.js';
import { createPluginRender, NoPluginFolderError, PLUGINS_DIR, pluginRenderPath, type PluginRender, type RenderConfig } from '../src/plugin-render.js';
import { put, snapshot } from './custom-fixture.js';
import { PLUGIN_ROOT } from '../src/template-refs.js';
import { AGENT_TIERS_DEFAULT } from '../src/types.js';
import { tempDir } from './temp-dir.js';
import { toWire } from '../src/wire-path.js';
import { HIVE_VARIABLES } from './variables.js';

// Each workspace's plugin folder (#316): the shipped plugin, the workspace's versions over it, every template rendered for it
const X_TEMPLATE = ['---', 'name: x', 'description: X', 'variables:', '  - delivery', '---', '{% if delivery == "stacked" %}A{% else %}B{% endif %}', ''].join('\n');
const DEFINED: RenderConfig['variableDefinitions'] = { delivery: { type: 'list', values: ['stacked', 'single'] } };
const BROKEN_X = '---\nname: x\ndescription: X\n---\n{{ missing }}\n'; // its body starts on line 5; strictVariables refuses it there
const Y_SKILL = '---\nname: y\ndescription: Y\n---\nY.\n';
const DESIGNER = '---\nname: designer\ndescription: Designs.\n---\nYou design.\n';
const EDITED = '---\nname: designer\ndescription: Designs.\n---\nEdited.\n';
const SHIPPED = { '.claude-plugin/plugin.json': '{"name":"hive","version":"0.1.0"}', 'skills/x/SKILL.md.liquid': X_TEMPLATE, 'skills/y/SKILL.md': Y_SKILL, 'agents/designer.md': DESIGNER };

interface Rig { home: string; source: string; codex: string; repo: string; logs: string[]; create(source?: string): PluginRender }

async function rig(t: TestContext, shipped: Record<string, string> = SHIPPED): Promise<Rig> {
  const [home, source, codex, repo] = await Promise.all(['home-', 'plugin-', 'codex-', 'repo-'].map((prefix) => tempDir(t, prefix)));
  await put(source, shipped);
  const logs: string[] = [];
  const create = (from = source): PluginRender => createPluginRender({ home, pluginSource: from, log: { error: (line) => logs.push(line) }, env: { CODEX_HOME: codex } });
  return { home, source, codex, repo, logs, create };
}

// Workspace a takes X's A branch by its own value; every other one has none and takes the else
const config = (repo: string, ...names: string[]): RenderConfig => ({
  gitlabHosts: [], variables: {}, variableDefinitions: DEFINED, agentTiers: AGENT_TIERS_DEFAULT,
  comb: { workspaces: names.map((name) => ({ name, path: repo, variables: name === 'a' ? { delivery: 'stacked' } : ({} as Record<string, string>), fork: null, nestedRepos: [] })) },
});
const version = (home: string, item: string, name: string, workspaces: string[], files: Record<string, string>, from: string | null = 'original') =>
  put(join(home, 'custom', 'hive', item, name), { 'version.json': JSON.stringify({ name, from, workspaces }), ...Object.fromEntries(Object.entries(files).map(([path, text]) => [`files/${path}`, text])) });
const text = (r: Rig, workspace: string, path: string): Promise<string> => readFile(join(pluginRenderPath(r.home, workspace), path), 'utf8');
const isThere = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

test('pluginRenderPath is <home>/plugins/<encoded name>, and throws for a name that would leave it or take a dot entry\'s place (#316)', () => {
  assert.equal(pluginRenderPath('/h', 'a'), join('/h', PLUGINS_DIR, 'a'));
  for (const name of ['', '.', '..', '.codex', '.tmp-a']) assert.throws(() => pluginRenderPath('/h', name), name);
});

test('with no version and no user item, a workspace\'s folder is the shipped plugin with every template rendered with its defaults, path for path (#316, #317)', async (t) => {
  const r = await rig(t);
  await r.create(pluginSource()).write(config(r.repo, 'a'));
  const { [HIVE_VARIABLES_FILE]: definitions, ...shipped } = await snapshot(pluginSource());
  assert.ok(definitions !== undefined, 'the source has the Hive\'s definitions, and no delivered folder does (#1262)');
  assert.ok(Object.keys(shipped).some((path) => path.endsWith('.liquid')), 'the shipped plugin has templates');
  const decode = (bytes: string | undefined): string => Buffer.from(bytes ?? '', 'base64').toString('utf8');
  // #338: a .md whose header has declarations is rendered too, under its own name; #665: so is an agent's with can:, its path read as the
  // render reads it, with /, since the snapshot's keys are native (agents\\x.md on Windows)
  const isTemplate = (path: string, raw: string): boolean => {
    const { header } = parseTemplate(raw);
    return path.endsWith('.liquid') || (path.endsWith('.md') && (hasDeclarations(header) || (toWire(path, process.platform).startsWith('agents/') && hasCapabilities(header))));
  };
  // #446: every delivered .md names the workspace's folder where its source says ${HIVE_PLUGIN_ROOT}
  const rooted = (path: string, raw: string): string => (deliveredName(path).endsWith('.md') ? raw.split(PLUGIN_ROOT).join(pluginRenderPath(r.home, 'a')) : raw);
  const expected = Object.fromEntries(Object.entries(shipped).map(([path, bytes]) => {
    if (!isTemplate(path, decode(bytes))) return [path, Buffer.from(rooted(path, decode(bytes))).toString('base64')];
    const result = renderTemplate(parseTemplate(decode(bytes)), { name: 'a', variables: {}, globals: {}, definitions: HIVE_VARIABLES, builtIns: NO_BUILT_INS });
    if (!result.ok) return assert.fail(`${path}: ${result.errors[0]?.message}`);
    return [deliveredName(path), Buffer.from(rooted(path, result.text)).toString('base64')];
  }));
  const delivered = await snapshot(pluginRenderPath(r.home, 'a'));
  assert.deepEqual(delivered, expected);
  for (const [path, bytes] of Object.entries(delivered)) assert.doesNotMatch(decode(bytes), /^basedOn:/m, `${path} is delivered with its basedOn`);
  // Codex's role reader parses an agent's header line by line: the delivery only takes the basedOn lines and the tier line (#1131) out and
  // writes Claude's tools line from can: (#665) last, can: itself as written; with every tier cell null, no model: line is written
  const BASED_ON_LINES = /^basedOn:\n(?: {2}- .*\n)+/m;
  const TIER_LINE = /^tier: .*\n/m;
  const withTools = (raw: string): string => {
    const { can } = parseTemplate(raw).header;
    return Array.isArray(can) ? raw.replace(/\n---\n/, `\ntools: ${toolsLine(can)}\n---\n`) : raw; // the first \n---\n closes the header
  };
  for (const path of Object.keys(shipped).filter((p) => p.startsWith('agents/') && p.endsWith('.md'))) {
    assert.equal(decode(delivered[path]), rooted(path, withTools(decode(shipped[path]).replace(BASED_ON_LINES, '').replace(TIER_LINE, ''))), path);
  }
});

test('a SKILL.md.liquid with a conditional reaches each workspace as SKILL.md with its own branch, and no .liquid file is left (#316)', async (t) => {
  const r = await rig(t);
  await r.create().write(config(r.repo, 'a', 'b'));
  assert.ok((await text(r, 'a', 'skills/x/SKILL.md')).endsWith('\n---\nA\n'));
  assert.ok((await text(r, 'b', 'skills/x/SKILL.md')).endsWith('\n---\nB\n'));
  for (const ws of ['a', 'b']) assert.deepEqual((await listFiles(pluginRenderPath(r.home, ws))).filter((p) => p.endsWith('.liquid')), [], ws);
});

test('an agent\'s version replaces agents/<name>.md in its workspace only; a version holding <name>.md.liquid leaves no shipped <name>.md beside the rendered one (#316)', async (t) => {
  const r = await rig(t);
  await version(r.home, 'designer', 'v1', ['a'], { 'designer.md': EDITED });
  await version(r.home, 'designer', 'v2', ['b'], { 'designer.md.liquid': '---\nname: designer\ndescription: Designs.\n---\nFor {{ workspace }}.\n' });
  await r.create().write(config(r.repo, 'a', 'b', 'c'));
  assert.equal(await text(r, 'a', 'agents/designer.md'), EDITED);
  assert.equal(await text(r, 'b', 'agents/designer.md'), '---\nname: designer\ndescription: Designs.\n---\nFor b.\n');
  assert.equal(await isThere(join(pluginRenderPath(r.home, 'b'), 'agents', 'designer.md.liquid')), false);
  assert.equal(await text(r, 'c', 'agents/designer.md'), DESIGNER, 'a workspace no version lists keeps the original');
});

test('a plain .md agent with basedOn is delivered under its own name without it and its body untouched; a plain .md without declarations stays byte for byte; a malformed one is left out (#338, decision 10)', async (t) => {
  const credited = '---\nname: planner\ndescription: Plans.\nmodel: opus\nbasedOn:\n  - { name: a, repo: b, ref: c, license: d, url: e }\n---\nPlan {{ x }}.\n';
  const r = await rig(t, { ...SHIPPED, 'agents/planner.md': credited, 'agents/broken.md': '---\nname: broken\ndescription: B\nbasedOn: x\n---\nB.\n' });
  await r.create().write(config(r.repo, 'a'));
  assert.equal(await text(r, 'a', 'agents/planner.md'), '---\nname: planner\ndescription: Plans.\nmodel: opus\n---\nPlan {{ x }}.\n', 'a .md is not Liquid: its body is delivered as is');
  assert.equal(await text(r, 'a', 'agents/designer.md'), DESIGNER);
  assert.equal(await text(r, 'a', 'skills/y/SKILL.md'), Y_SKILL);
  assert.equal(await isThere(join(pluginRenderPath(r.home, 'a'), 'agents', 'broken.md')), false, 'a .md that does not render is a failed item, as a .liquid one');
  assert.ok(r.logs.some((line) => line.startsWith('plugin render a: agents/broken.md:4 ')), r.logs.join('\n'));
});

test('a plain .md agent with can: is delivered with Claude\'s tools line; one with its own tools: and a skill with can: stay byte for byte; an unknown capability is left out (#665)', async (t) => {
  const reviewer = '---\nname: reviewer\ndescription: R\ncan: [read, shell]\n---\nReview.\n';
  const written = '---\nname: writer\ndescription: W\ncan: [read]\ntools: Read, mcp__graphify\n---\nWrite.\n';
  const skill = '---\nname: z\ndescription: Z\ncan: [read]\n---\nZ.\n';
  const typo = '---\nname: typo\ndescription: T\ncan: [read, fly]\n---\nT.\n';
  const r = await rig(t, { ...SHIPPED, 'agents/reviewer.md': reviewer, 'agents/writer.md': written, 'agents/typo.md': typo, 'skills/z/SKILL.md': skill });
  await r.create().write(config(r.repo, 'a'));
  assert.equal(await text(r, 'a', 'agents/reviewer.md'), '---\nname: reviewer\ndescription: R\ncan: [read, shell]\ntools: Read, Grep, Glob, Bash\n---\nReview.\n');
  assert.equal(await text(r, 'a', 'agents/writer.md'), written, 'a written tools: wins and nothing is rewritten');
  assert.equal(await text(r, 'a', 'skills/z/SKILL.md'), skill, 'can: means nothing in a skill');
  assert.equal(await isThere(join(pluginRenderPath(r.home, 'a'), 'agents', 'typo.md')), false, 'a typo never reaches Claude with a tool missing');
  assert.ok(r.logs.some((line) => line.startsWith('plugin render a: agents/typo.md:4 unknown capability "fly"')), r.logs.join('\n'));
});

test('a user-created skill is delivered to the workspace its version lists, and to no other (#316)', async (t) => {
  const r = await rig(t);
  await version(r.home, 'mine', 'v1', ['a'], { 'SKILL.md': '---\nname: mine\ndescription: Mine\n---\nMine.\n' }, null);
  await r.create().write(config(r.repo, 'a', 'b'));
  assert.equal(await isThere(join(pluginRenderPath(r.home, 'a'), 'skills', 'mine', 'SKILL.md')), true);
  assert.equal(await isThere(join(pluginRenderPath(r.home, 'b'), 'skills', 'mine')), false);
});

test('write(config, [\'a\']) leaves b\'s folder untouched: same inode, same mtime (#316)', async (t) => {
  const r = await rig(t);
  const render = r.create();
  await render.write(config(r.repo, 'a', 'b'));
  const before = await stat(join(pluginRenderPath(r.home, 'b'), 'skills', 'y', 'SKILL.md'));
  await version(r.home, 'designer', 'v1', ['a'], { 'designer.md': EDITED });
  await render.write(config(r.repo, 'a', 'b'), ['a']);
  const after = await stat(join(pluginRenderPath(r.home, 'b'), 'skills', 'y', 'SKILL.md'));
  assert.deepEqual([after.ino, after.mtimeMs], [before.ino, before.mtimeMs]);
  assert.equal(await text(r, 'a', 'agents/designer.md'), EDITED, 'a was rewritten');
});

test('a render error with a previous folder leaves it byte for byte and logs path, line and message, no home path (#316)', async (t) => {
  const r = await rig(t);
  const render = r.create();
  await render.write(config(r.repo, 'a'));
  const kept = await snapshot(pluginRenderPath(r.home, 'a'));
  await put(r.source, { 'skills/x/SKILL.md.liquid': BROKEN_X });
  await render.write(config(r.repo, 'a'), ['a']);
  assert.deepEqual(await snapshot(pluginRenderPath(r.home, 'a')), kept);
  assert.ok(r.logs.some((line) => line.startsWith('plugin render a: skills/x/SKILL.md.liquid:5 ') && line.includes('missing')), r.logs.join('\n'));
  assert.ok(r.logs.every((line) => !line.includes(r.home)), 'no home path in a log line');
});

test('with no previous folder, a failing skill is left out and every other item is written (#316)', async (t) => {
  const r = await rig(t, { ...SHIPPED, 'skills/x/SKILL.md.liquid': BROKEN_X });
  await r.create().write(config(r.repo, 'a'));
  const dir = pluginRenderPath(r.home, 'a');
  assert.equal(await isThere(join(dir, 'skills', 'x')), false);
  assert.equal(await text(r, 'a', 'skills/y/SKILL.md'), Y_SKILL);
  assert.equal(await text(r, 'a', 'agents/designer.md'), DESIGNER);
});

test('dir() throws NoPluginFolderError until a write lands, and for a workspace never written; a launch awaiting ready() after a queued write sees the new folder (#316, #317)', async (t) => {
  const r = await rig(t);
  const render = r.create();
  assert.throws(() => render.dir('a'), NoPluginFolderError);
  void render.write(config(r.repo, 'a'));
  await render.ready();
  assert.equal(render.dir('a'), pluginRenderPath(r.home, 'a'));
  assert.throws(() => render.dir('gone'), { name: 'NoPluginFolderError', message: 'workspace gone has no plugin folder' });
  assert.equal(await text(r, 'a', 'skills/y/SKILL.md'), Y_SKILL);
});

test('a folder an earlier boot left counts as the previous one: dir() answers it before any write, and a failing first write keeps it (#316)', async (t) => {
  const r = await rig(t, { ...SHIPPED, 'skills/x/SKILL.md.liquid': BROKEN_X });
  const dir = pluginRenderPath(r.home, 'a');
  await put(dir, { 'marker.md': 'from an earlier boot' });
  const render = r.create();
  assert.equal(render.dir('a'), dir);
  await render.write(config(r.repo, 'a'));
  assert.equal(await readFile(join(dir, 'marker.md'), 'utf8'), 'from an earlier boot');
  assert.equal(await readFile(join(copilotPluginDir(dir), 'marker.md'), 'utf8'), 'from an earlier boot', 'Copilot gets a copy of the kept folder (#1130)');
});

test('a crash\'s .tmp-a and .old-a are removed by the next write of a (#316)', async (t) => {
  const r = await rig(t);
  const root = join(r.home, PLUGINS_DIR);
  await put(root, { '.tmp-a/half.md': 'x', '.old-a/old.md': 'x' });
  await r.create().write(config(r.repo, 'a'));
  assert.deepEqual([await isThere(join(root, '.tmp-a')), await isThere(join(root, '.old-a'))], [false, false]);
});

test('a full write sweeps a workspace no longer in the config, with its Codex cache and roles; a kept one stays (#316)', async (t) => {
  const r = await rig(t);
  const render = r.create();
  await render.write(config(r.repo, 'a', 'b'));
  const [a, b] = [pluginRenderPath(r.home, 'a'), pluginRenderPath(r.home, 'b')];
  assert.equal(await isThere(pluginCacheDir(r.codex, b)), true, 'b had its copy');
  await render.write(config(r.repo, 'a'));
  assert.equal(await isThere(b), false);
  assert.equal(await isThere(join(r.codex, 'plugins', 'cache', marketplaceName(b))), false);
  assert.equal(await isThere(rolesDir(b)), false);
  assert.throws(() => render.dir('b'), NoPluginFolderError);
  assert.deepEqual([await isThere(a), await isThere(pluginCacheDir(r.codex, a)), await isThere(rolesDir(a))], [true, true, true]);
});

test('a write gives Copilot its own copy, every skill and agent, with model: only in the folder Claude loads; a sweep removes it (#1130)', async (t) => {
  const r = await rig(t, { ...SHIPPED, 'agents/designer.md': '---\nname: designer\ndescription: Designs.\nmodel: sonnet\n---\nYou design.\n' });
  const render = r.create();
  await render.write(config(r.repo, 'a', 'b'));
  const [a, b] = [pluginRenderPath(r.home, 'a'), pluginRenderPath(r.home, 'b')];
  const paths = async (dir: string): Promise<string[]> => Object.keys(await snapshot(dir)).sort();
  assert.deepEqual(await paths(copilotPluginDir(a)), await paths(a), 'the copy holds every file of the shared folder');
  assert.match(await text(r, 'a', join('agents', 'designer.md')), /^model: sonnet$/m, 'Claude\'s folder keeps the model');
  assert.doesNotMatch(await readFile(join(copilotPluginDir(a), 'agents', 'designer.md'), 'utf8'), /^model:/m, 'Copilot\'s copy has none');
  await render.write(config(r.repo, 'a'));
  assert.deepEqual([await isThere(copilotPluginDir(a)), await isThere(copilotPluginDir(b))], [true, false]);
});

test('a write the catalogue cannot read logs the class only and never rejects (#316)', async (t) => {
  const r = await rig(t);
  await mkdir(join(r.home, 'custom'), { recursive: true });
  await writeFile(join(r.home, 'custom', 'hive'), 'a file where a folder goes'); // readdir of custom/hive throws ENOTDIR
  await r.create().write(config(r.repo, 'a'));
  assert.ok(r.logs.some((line) => /^plugin render: not written \(\w+\)$/.test(line)), r.logs.join('\n'));
});

test('the HIVE_PLUGIN_ROOT placeholder becomes the workspace\'s absolute folder in every delivered .md, plain or rendered, and in its Codex copy (#446)', async (t) => {
  const plain = `---\nname: reviewer\ndescription: R\n---\nRead \`${PLUGIN_ROOT}/reference/design.md\`, run node "${PLUGIN_ROOT}/scripts/check-hv.mjs".\n`;
  const liquid = `---\nname: maker\ndescription: D\n---\n{{ workspace }} reads ${PLUGIN_ROOT}/reference/skeleton.hv.html\n`;
  const r = await rig(t, { ...SHIPPED, 'agents/reviewer.md': plain, 'agents/maker.md.liquid': liquid, 'reference/design.md': `node "${PLUGIN_ROOT}/scripts/check-hv.mjs"\n` });
  await r.create().write(config(r.repo, 'a'));
  const dir = pluginRenderPath(r.home, 'a');
  assert.equal(await text(r, 'a', 'agents/reviewer.md'), `---\nname: reviewer\ndescription: R\n---\nRead \`${dir}/reference/design.md\`, run node "${dir}/scripts/check-hv.mjs".\n`);
  assert.equal(await text(r, 'a', 'agents/maker.md'), `---\nname: maker\ndescription: D\n---\na reads ${dir}/reference/skeleton.hv.html\n`);
  assert.equal(await text(r, 'a', 'reference/design.md'), `node "${dir}/scripts/check-hv.mjs"\n`);
  for (const path of await listFiles(dir)) assert.doesNotMatch(await text(r, 'a', path), /HIVE_PLUGIN_ROOT/, path);
  const codexCopy = await readFile(join(pluginCacheDir(r.codex, dir), 'agents', 'reviewer.md'), 'utf8');
  assert.ok(codexCopy.includes(`${dir}/scripts/check-hv.mjs`), 'Codex reads the same absolute path');
});

test('a workspace\'s value renders in its own folder, over the global one, and the plugin\'s own definitions reach every render (#621, #1262)', async (t) => {
  const r = await rig(t, { ...SHIPPED, 'variables.yaml': 'mood: { type: text, default: calm }\n', 'skills/z/SKILL.md.liquid': '---\nname: z\ndescription: Z\n---\n{{ mood }}\n' });
  const base = config(r.repo, 'a', 'b', 'c');
  const own: Record<string, RenderConfig['variables']> = { a: { delivery: 'single' }, b: {}, c: { mood: 'bold' } };
  await r.create().write({ ...base, variables: { delivery: 'stacked' }, comb: { workspaces: base.comb.workspaces.map((w) => ({ ...w, variables: own[w.name] })) } });
  assert.deepEqual(r.logs, []);
  const ends = async (name: string, skill: string): Promise<string | undefined> => (await text(r, name, `skills/${skill}/SKILL.md`)).split('\n').at(-2);
  assert.deepEqual([await ends('a', 'x'), await ends('b', 'x')], ['B', 'A'], 'a\'s own value over the global one, which b reads');
  assert.deepEqual([await ends('a', 'z'), await ends('c', 'z')], ['calm', 'bold']);
});

test('each workspace renders with its built-ins from the config: its fork, its base branch over the config\'s, its nested repos (#742)', async (t) => {
  const reads = '---\nname: x\ndescription: X\n---\n{% if fork %}{{ fork.remote }} {{ fork.pr }}{% else %}none{% endif %} {{ baseBranch }} {{ nestedRepos | join: "," }}\n';
  const r = await rig(t, { ...SHIPPED, 'skills/x/SKILL.md.liquid': reads });
  await r.create().write({ baseBranch: 'main', gitlabHosts: [], variables: {}, variableDefinitions: {}, agentTiers: AGENT_TIERS_DEFAULT, comb: { workspaces: [
    { name: 'a', path: r.repo, variables: {}, fork: { remote: 'upstream', pr: 'ask', sync: 'github' }, nestedRepos: ['docs'], baseBranch: 'devtest' },
    { name: 'b', path: r.repo, variables: {}, fork: null, nestedRepos: [] },
  ] } });
  assert.ok((await text(r, 'a', 'skills/x/SKILL.md')).endsWith('\n---\nupstream ask devtest docs\n'));
  assert.ok((await text(r, 'b', 'skills/x/SKILL.md')).endsWith('\n---\nnone main \n'), 'no fork, the config\'s base, no nested repo');
});

test('a fork workspace\'s rendered /hive:pr reads its original\'s remote; a plain one has no fork rule (#742)', async (t) => {
  const r = await rig(t);
  await r.create(pluginSource()).write({ gitlabHosts: [], variables: {}, variableDefinitions: {}, agentTiers: AGENT_TIERS_DEFAULT, comb: { workspaces: [
    { name: 'a', path: r.repo, variables: {}, fork: { remote: 'upstream', pr: 'original' }, nestedRepos: [] },
    { name: 'b', path: r.repo, variables: {}, fork: null, nestedRepos: [] },
  ] } });
  assert.ok((await text(r, 'a', 'skills/pr/SKILL.md')).includes('`git remote get-url upstream`'));
  assert.ok(!(await text(r, 'b', 'skills/pr/SKILL.md')).includes('this workspace is a fork'));
});
