import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { marketplaceName, tomlString } from '../src/agents/codex-home.js';
import { copilotHooksFiles } from '../src/agents/copilot-hooks.js';
import { commandShimSource } from '../src/command-shim.js';
import type { Machine, MachineFs } from '../src/machine.js';
import type { AgentId } from '../src/types.js';
import { distroPluginDir, prepareDistroHome, syncDistroHooks } from '../src/wsl/distro-home.js';
import { fakeMachine } from './fake-machine.js';

// An in-memory disk, '/'-separated, recording what a caller did to it
type Op = { kind: 'write' | 'rm' | 'chmod' | 'mkdir'; path: string; mode?: number };
function memoryDisk(initial: Record<string, string> = {}) {
  const files = new Map<string, { data: Buffer; mode: number }>(Object.entries(initial).map(([p, t]) => [p, { data: Buffer.from(t), mode: 0o644 }]));
  const dirs = new Map<string, number>();
  const ops: Op[] = [];
  const enoent = (p: string) => Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
  const under = (dir: string) => [...files.keys()].filter((p) => p.startsWith(`${dir}/`));
  const fs = {
    async mkdir(p: string, o?: { mode?: number | string }) { ops.push({ kind: 'mkdir', path: p, mode: o?.mode as number }); dirs.set(p, Number(o?.mode ?? 0o777)); return undefined; },
    async chmod(p: string, mode: number | string) {
      ops.push({ kind: 'chmod', path: p, mode: Number(mode) });
      const f = files.get(p);
      if (f !== undefined) f.mode = Number(mode); else dirs.set(p, Number(mode));
    },
    async writeFile(p: string, data: string | Uint8Array, o?: { mode?: number | string }) {
      ops.push({ kind: 'write', path: p, mode: o?.mode as number });
      files.set(p, { data: Buffer.from(data), mode: Number(o?.mode ?? 0o666) });
    },
    async readFile(p: string, o: { maxBytes: number; encoding?: BufferEncoding }) {
      const f = files.get(p);
      if (f === undefined) throw enoent(p);
      return o.encoding === undefined ? f.data : f.data.toString(o.encoding);
    },
    async rm(p: string) { ops.push({ kind: 'rm', path: p }); files.delete(p); },
    async rename(from: string, to: string) {
      const f = files.get(from);
      if (f === undefined) throw enoent(from);
      ops.push({ kind: 'write', path: to }); // a rename over a file is its write, as far as a caller sees
      files.delete(from);
      files.set(to, f);
    },
    async readdir(p: string, o?: { withFileTypes: true; recursive?: boolean }) {
      const rel = under(p).map((f) => f.slice(p.length + 1));
      if (o !== undefined && rel.length === 0) throw enoent(p);
      if (o === undefined) return [...new Set(rel.map((r) => r.split('/')[0]))];
      return rel.map((r) => {
        const i = r.lastIndexOf('/');
        return { name: r.slice(i + 1), parentPath: i < 0 ? p : `${p}/${r.slice(0, i)}`, isFile: () => true };
      });
    },
  };
  return { files, dirs, ops, fs: fs as unknown as Partial<MachineFs>, text: (p: string) => files.get(p)?.data.toString() };
}

const HOME = '/home/u/.config/agent-hive/wsl';
const SECRET = `x-hive-secret: ${'ab'.repeat(32)}`;
const TEMPLATE = 'shim __HIVE_COMMAND__ __HIVE_LANGUAGE__ __HIVE_PLATFORM__\n';
const opts = { relayPort: 5151, secretLine: SECRET, shimWords: ['pnpm', 'git'], language: 'en' as const, planSidebar: false };

function setup(hostFiles: Record<string, string> = {}, codexHome?: string) {
  const distroDisk = memoryDisk();
  const hostDisk = memoryDisk({ [commandShimSource()]: TEMPLATE, ...hostFiles });
  const distro = fakeMachine({ env: {}, fs: distroDisk.fs, info: { platform: 'linux', homedir: '/home/u', ...(codexHome === undefined ? {} : { codexHome }) } });
  const host = fakeMachine({ fs: hostDisk.fs, info: { platform: 'linux', homedir: '/h' } });
  return { distro, host, distroDisk, hostDisk };
}

test('prepareDistroHome writes the hooks, the secret and the shims under the distro home', async () => {
  const { distro, host, distroDisk } = setup();
  const home = await prepareDistroHome(distro, host, opts);
  assert.deepEqual(home, { root: HOME, hooksPath: `${HOME}/hooks.json`, secretFile: `${HOME}/hive.secret`, commandShims: `${HOME}/bin` });
  assert.equal(distroDisk.dirs.get(HOME), 0o700);
  assert.equal(distroDisk.files.get(`${HOME}/hive.secret`)?.mode, 0o600);
  assert.equal(distroDisk.text(`${HOME}/hive.secret`), `${SECRET}\n`);
  const hooks = distroDisk.text(`${HOME}/hooks.json`) ?? '';
  assert.match(hooks, /127\.0\.0\.1:5151/);
  assert.match(hooks, /\$HIVE_SECRET_FILE/);
  assert.equal(distroDisk.dirs.get(`${HOME}/bin`), 0o755);
  assert.equal(distroDisk.text(`${HOME}/bin/pnpm`), "shim 'pnpm' 'en' 'linux'\n");
  assert.equal(distroDisk.files.get(`${HOME}/bin/pnpm`)?.mode, 0o755);
  const paths = distroDisk.ops.map((o) => o.path);
  assert.ok(paths.every((p) => p.startsWith(`${HOME}`) && !p.includes('\\')));
});

test('a second prepareDistroHome with the same content writes nothing', async () => {
  const { distro, host, distroDisk } = setup();
  await prepareDistroHome(distro, host, opts);
  distroDisk.ops.length = 0;
  await prepareDistroHome(distro, host, opts);
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'write' || o.kind === 'rm'), []);
});

test('prepareDistroHome writes Copilot\'s hooks plugin for the relay\'s port, private, and again only for another port (#1332)', async () => {
  const { distro, host, distroDisk } = setup();
  const plugin = `${HOME}/copilot/hooks-plugin`;
  const writes = (): string[] => distroDisk.ops.filter((o) => o.kind === 'write' && o.path.startsWith(plugin)).map((o) => o.path);
  await prepareDistroHome(distro, host, opts);
  for (const { path, text } of copilotHooksFiles(opts.relayPort)) {
    assert.deepEqual([distroDisk.text(`${plugin}/${path}`), distroDisk.files.get(`${plugin}/${path}`)?.mode], [text, 0o600], path);
  }
  assert.deepEqual([distroDisk.dirs.get(`${plugin}/.claude-plugin`), distroDisk.dirs.get(`${plugin}/hooks`)], [0o700, 0o700]);
  distroDisk.ops.length = 0;
  await prepareDistroHome(distro, host, opts);
  assert.deepEqual(writes(), []);
  await prepareDistroHome(distro, host, { ...opts, relayPort: 6161 });
  assert.deepEqual(writes(), [`${plugin}/hooks/hooks.json`], 'the manifest holds no port');
  assert.match(distroDisk.text(`${plugin}/hooks/hooks.json`) ?? '', /127\.0\.0\.1:6161/);
});

test('the distro\'s hooks.json turns the plan sidebar off, and says nothing about it once it is allowed (#1261)', async () => {
  const { distro, host, distroDisk } = setup();
  const enabledPlugins = (): unknown => JSON.parse(distroDisk.text(`${HOME}/hooks.json`) ?? '{}').enabledPlugins;
  await prepareDistroHome(distro, host, opts);
  assert.deepEqual(enabledPlugins(), { 'cc-plugin-plan@builtin': false });
  await prepareDistroHome(distro, host, { ...opts, planSidebar: true });
  assert.equal(enabledPlugins(), undefined);
});

test('syncDistroHooks brings hooks.json alone up to date, and writes nothing when the value did not change (#1261)', async () => {
  const { distro, host, distroDisk } = setup();
  await prepareDistroHome(distro, host, opts);
  const before = distroDisk.text(`${HOME}/hooks.json`);
  distroDisk.ops.length = 0;
  await syncDistroHooks(distro, opts.relayPort, false);
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'write'), []);
  await syncDistroHooks(distro, opts.relayPort, true);
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'write').map((o) => o.path), [`${HOME}/hooks.json`]);
  assert.equal(JSON.parse(distroDisk.text(`${HOME}/hooks.json`) ?? '{}').enabledPlugins, undefined);
  assert.equal(distroDisk.files.get(`${HOME}/hooks.json`)?.mode, 0o600);
  await Promise.all([syncDistroHooks(distro, opts.relayPort, true), syncDistroHooks(distro, opts.relayPort, false)]);
  assert.equal(distroDisk.text(`${HOME}/hooks.json`), before, 'two runs at once: the later value is the one left');
});

test('a changed word set writes the new shim and deletes the stale one', async () => {
  const { distro, host, distroDisk } = setup();
  await prepareDistroHome(distro, host, opts);
  distroDisk.ops.length = 0;
  await prepareDistroHome(distro, host, { ...opts, shimWords: ['pnpm', 'make'] });
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'write').map((o) => o.path), [`${HOME}/bin/make`]);
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'rm').map((o) => o.path), [`${HOME}/bin/git`]);
});

test('prepareDistroHome refuses a bad secret line and a word that is a path', async () => {
  const { distro, host, distroDisk } = setup();
  await assert.rejects(prepareDistroHome(distro, host, { ...opts, secretLine: 'x-hive-secret: nope' }));
  await assert.rejects(prepareDistroHome(distro, host, { ...opts, shimWords: ['a/b'] }));
  await assert.rejects(prepareDistroHome(distro, host, { ...opts, shimWords: ['..'] }));
  assert.equal(distroDisk.files.size, 0);
});

const PLUGIN = '/h/plugins/ws';
const plugins = { dir: () => PLUGIN };
// As the render leaves them: the workspace's folder, its roles and Copilot copy beside it, another workspace's and a render in progress
const pluginFiles = {
  [`${PLUGIN}/plugin.json`]: 'a', [`${PLUGIN}/skills/x/SKILL.md`]: 'b', [`${PLUGIN}/.claude-plugin/plugin.json`]: 'm',
  '/h/plugins/.codex/ws/planner.toml': 'r', '/h/plugins/.copilot/ws/skills/x/SKILL.md': 'k',
  '/h/plugins/.codex/other/planner.toml': 'o', '/h/plugins/.tmp-ws/d': 'd',
};
const DISTRO_PLUGINS = `${HOME}/plugins`;
const DEST = `${DISTRO_PLUGINS}/ws`;
const ROLES = `${DISTRO_PLUGINS}/.codex/ws`;
const COPILOT = `${DISTRO_PLUGINS}/.copilot/ws`;

const copy = (distro: Machine, host: Machine, agent: AgentId = 'claude') => distroPluginDir(distro, host, plugins, 'ws', agent);
const writes = (d: ReturnType<typeof memoryDisk>) => d.ops.filter((o) => o.kind === 'write' && !o.path.endsWith('.hive-new')).map((o) => o.path).sort();

test('distroPluginDir copies the folder, its manifest included, and the Codex and Copilot ones beside it, once, and answers the distro folder (#1330)', async () => {
  const { distro, host, distroDisk } = setup(pluginFiles);
  assert.equal(await copy(distro, host), DEST);
  assert.deepEqual(writes(distroDisk), [
    `${DEST}/.claude-plugin/plugin.json`, `${DEST}/.hive-manifest.json`, `${DEST}/plugin.json`, `${DEST}/skills/x/SKILL.md`,
    `${ROLES}/.hive-manifest.json`, `${ROLES}/planner.toml`, `${COPILOT}/.hive-manifest.json`, `${COPILOT}/skills/x/SKILL.md`,
  ].sort());
  assert.equal(distroDisk.dirs.get(`${DEST}/skills/x`), 0o700);
  distroDisk.ops.length = 0;
  await copy(distro, host);
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'write' || o.kind === 'rm'), []);
});

test('a role removed on the host goes from the distro; a per-agent folder the host does not have is an empty one (#1330)', async () => {
  const { distro, host, distroDisk, hostDisk } = setup({ ...pluginFiles, '/h/plugins/.codex/ws/tdd.toml': 't' });
  await copy(distro, host);
  hostDisk.files.delete('/h/plugins/.codex/ws/tdd.toml');
  hostDisk.files.delete('/h/plugins/.copilot/ws/skills/x/SKILL.md');
  await copy(distro, host);
  assert.deepEqual([distroDisk.files.has(`${ROLES}/tdd.toml`), distroDisk.files.has(`${ROLES}/planner.toml`), distroDisk.files.has(`${COPILOT}/skills/x/SKILL.md`)], [false, true, false]);
  assert.ok(distroDisk.files.has(`${DEST}/plugin.json`));
});

const CODEX = '/home/u/.codex';
const cacheIn = (codexHome: string): string => `${codexHome}/plugins/cache/${marketplaceName(DEST)}/hive/current`;
const skillFiles = { ...pluginFiles, [`${PLUGIN}/skills/x/SKILL.md`]: `Read ${PLUGIN}/reference/a.md` };

test('for codex the plugin also goes to its cache in the distro\'s Codex home, the default or the configured one, naming the distro\'s folder (#1331)', async () => {
  for (const codexHome of [undefined, '/srv/codex']) {
    const { distro, host, distroDisk, hostDisk } = setup(skillFiles, codexHome);
    const cache = cacheIn(codexHome ?? CODEX);
    assert.equal(await copy(distro, host, 'codex'), DEST);
    const written = writes(distroDisk).filter((path) => !path.startsWith(`${HOME}/`));
    assert.deepEqual(written, ['.claude-plugin/plugin.json', '.hive-manifest.json', 'plugin.json', 'skills/x/SKILL.md'].map((rel) => `${cache}/${rel}`));
    assert.equal(distroDisk.text(`${cache}/skills/x/SKILL.md`), `Read ${DEST}/reference/a.md`);
    assert.deepEqual(hostDisk.ops, [], 'nothing on the host is touched');
  }
});

test('codex\'s copy is by hash: a second run writes nothing, a skill gone from the host goes, a deleted Codex home is copied again (#1331)', async () => {
  const { distro, host, distroDisk, hostDisk } = setup(skillFiles);
  const cache = cacheIn(CODEX);
  await copy(distro, host, 'codex');
  distroDisk.ops.length = 0;
  await copy(distro, host, 'codex');
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'write' || o.kind === 'rm'), []);
  for (const path of [...distroDisk.files.keys()]) if (path.startsWith(`${CODEX}/`)) distroDisk.files.delete(path);
  await copy(distro, host, 'codex');
  assert.equal(distroDisk.text(`${cache}/plugin.json`), 'a');
  hostDisk.files.delete(`${PLUGIN}/skills/x/SKILL.md`);
  await copy(distro, host, 'codex');
  assert.deepEqual([distroDisk.files.has(`${cache}/skills/x/SKILL.md`), distroDisk.files.has(`${cache}/plugin.json`)], [false, true]);
});

test('codex\'s copy touches its own folder alone: the user\'s config.toml and another marketplace stay (#1331)', async () => {
  const { distro, host, distroDisk, hostDisk } = setup(skillFiles);
  const theirs = { [`${CODEX}/config.toml`]: 'model = "theirs"\n', [`${CODEX}/plugins/cache/agent-hive-00000000/hive/current/plugin.json`]: 'theirs' };
  for (const [path, text] of Object.entries(theirs)) distroDisk.files.set(path, { data: Buffer.from(text), mode: 0o600 });
  await copy(distro, host, 'codex');
  hostDisk.files.delete(`${PLUGIN}/skills/x/SKILL.md`);
  await copy(distro, host, 'codex');
  for (const [path, text] of Object.entries(theirs)) assert.equal(distroDisk.text(path), text);
  assert.ok(distroDisk.ops.every((o) => o.path.startsWith(HOME) || o.path.startsWith(cacheIn(CODEX))), JSON.stringify(distroDisk.ops));
});

test('a claude or a copilot run leaves the distro\'s Codex home alone (#1331)', async () => {
  for (const agent of ['claude', 'copilot'] as const) {
    const { distro, host, distroDisk } = setup(skillFiles);
    await copy(distro, host, agent);
    assert.ok(distroDisk.ops.every((o) => o.path.startsWith(HOME)), agent);
  }
});

test('a workspace with no folder, or a per-agent folder that cannot be read, rejects (#1330)', async () => {
  const none = setup();
  await assert.rejects(copy(none.distro, none.host), { code: 'ENOENT' });
  const { distro, hostDisk } = setup(pluginFiles);
  const read = hostDisk.fs.readdir as (path: string, options: unknown) => Promise<unknown>;
  const readdir = async (path: string, options: unknown): Promise<unknown> => {
    if (path === '/h/plugins/.copilot/ws') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    return read(path, options);
  };
  const host = fakeMachine({ fs: { ...hostDisk.fs, readdir } as unknown as Partial<MachineFs>, info: { platform: 'linux', homedir: '/h' } });
  await assert.rejects(copy(distro, host), { code: 'EACCES' });
});

test('a distro copied before its files were rewritten gets them corrected (#1330)', async () => {
  const skill = `Read ${PLUGIN}/reference/a.md`;
  const { distro, host, distroDisk } = setup({ [`${PLUGIN}/skills/x/SKILL.md`]: skill });
  const manifest = { 'skills/x/SKILL.md': createHash('sha256').update(skill).digest('hex') };
  distroDisk.files.set(`${DEST}/skills/x/SKILL.md`, { data: Buffer.from(skill), mode: 0o600 });
  distroDisk.files.set(`${DEST}/.hive-manifest.json`, { data: Buffer.from(JSON.stringify(manifest)), mode: 0o600 });
  await copy(distro, host);
  assert.equal(distroDisk.text(`${DEST}/skills/x/SKILL.md`), `Read ${DEST}/reference/a.md`);
});

test('distroPluginDir rewrites only a changed file and deletes a removed one', async () => {
  const { distro, host, distroDisk, hostDisk } = setup(pluginFiles);
  await copy(distro, host);
  distroDisk.ops.length = 0;
  hostDisk.files.set(`${PLUGIN}/plugin.json`, { data: Buffer.from('a2'), mode: 0o644 });
  await copy(distro, host);
  assert.deepEqual(writes(distroDisk), [`${DEST}/.hive-manifest.json`, `${DEST}/plugin.json`]);
  distroDisk.ops.length = 0;
  hostDisk.files.delete(`${PLUGIN}/skills/x/SKILL.md`);
  await copy(distro, host);
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'rm').map((o) => o.path), [`${DEST}/skills/x/SKILL.md`]);
  assert.equal(distroDisk.files.has(`${DEST}/skills/x/SKILL.md`), false);
});

test('distroPluginDir treats an unparsable manifest as empty and refuses a dot workspace name', async () => {
  const { distro, host, distroDisk } = setup(pluginFiles);
  distroDisk.files.set(`${DEST}/.hive-manifest.json`, { data: Buffer.from('{nope'), mode: 0o644 });
  await copy(distro, host);
  assert.ok(distroDisk.files.has(`${DEST}/plugin.json`));
  await assert.rejects(distroPluginDir(distro, host, plugins, '.x', 'claude'));
  await assert.rejects(distroPluginDir(distro, host, plugins, '', 'claude'));
});

test('prepareDistroHome repairs a drifted mode on a file whose text already matches', async () => {
  const { distro, host, distroDisk } = setup();
  await prepareDistroHome(distro, host, opts);
  const secret = distroDisk.files.get(`${HOME}/hive.secret`);
  assert.ok(secret !== undefined);
  secret.mode = 0o644;
  await prepareDistroHome(distro, host, opts);
  assert.equal(distroDisk.files.get(`${HOME}/hive.secret`)?.mode, 0o600);
});

test('prepareDistroHome refuses a relay port that is not a port', async () => {
  const { distro, host } = setup();
  await assert.rejects(prepareDistroHome(distro, host, { ...opts, relayPort: Number.NaN }));
  await assert.rejects(prepareDistroHome(distro, host, { ...opts, relayPort: 70_000 }));
});

test('distroPluginDir never removes a path a crafted manifest key points outside the plugin folder', async () => {
  const { distro, host, distroDisk } = setup(pluginFiles);
  const hash = 'ab'.repeat(32);
  const manifest = { '../../hive.secret': hash, '..': hash, '': hash, 'a\\b': hash, 'skills/../../../hive.secret': hash, './x': hash };
  distroDisk.files.set(`${DEST}/.hive-manifest.json`, { data: Buffer.from(JSON.stringify(manifest)), mode: 0o600 });
  await copy(distro, host);
  assert.deepEqual(distroDisk.ops.filter((o) => o.kind === 'rm'), []);
});

test('distroPluginDir replaces a file that became a folder', async () => {
  const { distro, host, distroDisk, hostDisk } = setup(pluginFiles);
  await copy(distro, host);
  hostDisk.files.delete(`${PLUGIN}/plugin.json`);
  hostDisk.files.set(`${PLUGIN}/plugin.json/inner`, { data: Buffer.from('i'), mode: 0o644 });
  await copy(distro, host);
  const ops = distroDisk.ops.map((o) => `${o.kind} ${o.path}`);
  assert.ok(ops.indexOf(`rm ${DEST}/plugin.json`) < ops.indexOf(`mkdir ${DEST}/plugin.json`));
  assert.equal(distroDisk.text(`${DEST}/plugin.json/inner`), 'i');
});

test('distroPluginDir from a win32 host writes /-separated distro paths and manifest keys, and names the distro\'s folder in every text (#1330)', async () => {
  const root = 'C:\\h\\plugins\\ws';
  const script = `// ${root}\n`;
  const files = new Map([
    [`${root}\\.claude-plugin\\plugin.json`, 'm'], [`${root}\\agents\\planner.md`, `Read ${root}/skills/plan/SKILL.md, then ${root}/reference/a.md`],
    [`${root}\\skills\\x\\SKILL.md`, 'b'], [`${root}\\scripts\\a.mjs`, script],
    ['C:\\h\\plugins\\.codex\\ws\\planner.toml', `developer_instructions = ${tomlString(`Read ${root}/skills/plan/SKILL.md`)}\n`],
    ['C:\\h\\plugins\\.copilot\\ws\\agents\\planner.md', `Read ${root}/skills/plan/SKILL.md`],
  ]);
  const hostFs = {
    async readdir(p: string) {
      return [...files.keys()].filter((f) => f.startsWith(`${p}\\`)).map((f) => {
        const i = f.lastIndexOf('\\');
        return { name: f.slice(i + 1), parentPath: f.slice(0, i), isFile: () => true };
      });
    },
    async readFile(p: string) {
      const text = files.get(p);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return Buffer.from(text);
    },
  };
  const distroDisk = memoryDisk();
  const distro = fakeMachine({ fs: distroDisk.fs, info: { platform: 'linux', homedir: '/home/u' } });
  const host = fakeMachine({ fs: hostFs as unknown as Partial<MachineFs>, info: { platform: 'win32', homedir: 'C:\\h' } });
  await distroPluginDir(distro, host, { dir: () => root }, 'ws', 'claude');
  assert.ok(distroDisk.ops.every((o) => !o.path.includes('\\')));
  assert.deepEqual(Object.keys(JSON.parse(distroDisk.text(`${DEST}/.hive-manifest.json`) ?? '{}')).sort(), ['.claude-plugin/plugin.json', 'agents/planner.md', 'scripts/a.mjs', 'skills/x/SKILL.md']);
  assert.equal(distroDisk.text(`${DEST}/skills/x/SKILL.md`), 'b');
  assert.equal(distroDisk.text(`${DEST}/agents/planner.md`), `Read ${DEST}/skills/plan/SKILL.md, then ${DEST}/reference/a.md`);
  assert.equal(distroDisk.text(`${ROLES}/planner.toml`), `developer_instructions = "Read ${DEST}/skills/plan/SKILL.md"\n`);
  assert.equal(distroDisk.text(`${COPILOT}/agents/planner.md`), `Read ${DEST}/skills/plan/SKILL.md`, 'the workspace\'s folder, as the render names it in the copy too');
  assert.equal(distroDisk.text(`${DEST}/scripts/a.mjs`), script, 'only a .md or a .toml is rewritten');
});

test('distroPluginDir replaces a folder that became a file', async () => {
  const { distro, host, distroDisk, hostDisk } = setup(pluginFiles);
  await copy(distro, host);
  hostDisk.files.delete(`${PLUGIN}/skills/x/SKILL.md`);
  hostDisk.files.set(`${PLUGIN}/skills/x`, { data: Buffer.from('now a file'), mode: 0o644 });
  distroDisk.dirs.set(`${DEST}/skills/x`, 0o700); // the folder the rm of SKILL.md leaves behind
  const rename = distroDisk.fs.rename;
  let refused = false;
  distroDisk.fs.rename = async (from, to) => {
    if (to === `${DEST}/skills/x` && distroDisk.dirs.has(to) && !refused) { refused = true; throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' }); }
    return rename?.(from, to);
  };
  const again = fakeMachine({ fs: distroDisk.fs, info: { platform: 'linux', homedir: '/home/u' } }); // fakeMachine copies fs at creation
  await copy(again, host);
  assert.equal(distroDisk.text(`${DEST}/skills/x`), 'now a file');
  assert.ok(distroDisk.ops.some((o) => o.kind === 'rm' && o.path === `${DEST}/skills/x`));
});

test('what a login left behind goes when the folder is prepared, and a removal that fails stops nothing (#1335)', async () => {
  const { distro, host, distroDisk } = setup();
  const left = `${HOME}/logins/a-crash`;
  distroDisk.files.set(left, { data: Buffer.from('x'), mode: 0o600 });
  await prepareDistroHome(distro, host, opts);
  assert.equal(distroDisk.files.has(left), false);
  distroDisk.files.set(left, { data: Buffer.from('x'), mode: 0o600 });
  const broken: Machine = { ...distro, fs: { ...distro.fs, rm: async () => { throw new Error('busy'); } } };
  assert.equal((await prepareDistroHome(broken, host, opts)).root, HOME);
});
