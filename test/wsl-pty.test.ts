import assert from 'node:assert/strict';
import type { Stats } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { test, type TestContext } from 'node:test';
import { marketplaceName } from '../src/agents/codex-home.js';
import { runners } from '../src/agents/registry.js';
import type { AgentRun, McpServer } from '../src/agents/runner.js';
import { MachineError, type MachineFs, type MachineInfo, type RunInputs, type RunSpec } from '../src/machine.js';
import { createPtyHost } from '../src/pty-host.js';
import { ptyCommand } from '../src/spawn.js';
import type { Exec } from '../src/types.js';
import { STOP_SCRIPT } from '../src/wsl/distro-stop.js';
import { createWslPty, type WslPtyDeps, withoutConptyTitle } from '../src/wsl/wsl-pty.js';
import { fakeMachine, HOST_PATHS } from './fake-machine.js';
import { fakePtys } from './fakes.js';
import { tempDir } from './temp-dir.js';

// The distro's paths are POSIX strings on purpose: the fake machine is linux and nothing here touches the host's disk
const WSL = ['C:\\Windows\\System32\\wsl.exe'];
const DISTRO = 'Ubuntu';
const DISTRO_HOME = '/home/u';
const ROOT = `${DISTRO_HOME}/.config/agent-hive/wsl`;
const HOME = { root: ROOT, hooksPath: `${ROOT}/hooks.json`, secretFile: `${ROOT}/hive.secret`, commandShims: `${ROOT}/bin` };
const PLUGIN = `${ROOT}/plugins/acme`;
const RELAY = 5151;
const SECRET = 'fake-secret-944';
const LENT = 'fake-lent-944';
const CWD = '/home/u/repo/.hive/worktrees/hive-1-task';
const ENV_FILE = `${ROOT}/command-shims-env/P1.sh`;
const RUN_DIR = `${ROOT}/runs/P1`;
const RUN_SH = `${RUN_DIR}/run.sh`; // an agent's shell line (#1331)
const HOST_CWD = 'host-cwd'; // never a path the distro sees
const RUN: RunInputs = { withHive: true, external: [], extraArgs: [], session: { id: 'S1', resume: false } };
const HANDLERS = { onExit: (): void => {}, onError: (): void => {} };

const stats = (dir: boolean): Stats => ({ isDirectory: () => dir, isFile: () => !dir }) as unknown as Stats;

const agentFile = (name: string, body: string): string => `---\nname: ${name}\ndescription: ${name} works.\n---\n${body}\n`;
const PLANNER_BODY = `Read ${PLUGIN}/skills/plan/SKILL.md`; // as the sync rewrites it
const AGENT_FILES: Record<string, string> = { 'designer.md': agentFile('designer', 'Design.'), 'planner.md': agentFile('planner', PLANNER_BODY) };

// An in-memory distro disk: the folders that exist, what was written and removed
function distroDisk() {
  const dirs = new Set([CWD]);
  const files = new Map<string, string>();
  const removed: string[] = [];
  const writes = new Map<string, { mode: unknown; flag: unknown; afterRm: boolean }>();
  const plugin = new Map(Object.entries(AGENT_FILES).map(([name, text]) => [`${PLUGIN}/agents/${name}`, text])); // the copy the sync made; not a file of the run
  const fs: Partial<MachineFs> = {
    stat: async (p) => {
      if (!dirs.has(p)) throw new MachineError(`ENOENT ${p}`, { code: 'ENOENT' });
      return stats(true);
    },
    mkdir: async (p) => { dirs.add(p); return undefined; },
    chmod: async () => undefined,
    writeFile: async (p, data, o) => {
      writes.set(p, { mode: o?.mode, flag: o?.flag, afterRm: removed.includes(p) });
      files.set(p, String(data));
    },
    rm: async (p) => { removed.push(p); files.delete(p); dirs.delete(p); },
    readdir: (async (p: string) => {
      const names = [...plugin.keys()].filter((file) => file.startsWith(`${p}/`)).map((file) => file.slice(p.length + 1));
      if (names.length === 0) throw new MachineError(`ENOENT ${p}`, { code: 'ENOENT' });
      return names;
    }) as unknown as MachineFs['readdir'],
    readFile: (async (p: string) => {
      const text = plugin.get(p);
      if (text === undefined) throw new MachineError(`ENOENT ${p}`, { code: 'ENOENT' });
      return text;
    }) as unknown as MachineFs['readFile'],
  };
  return { dirs, files, plugin, removed, writes, fs };
}

function setup(over: Partial<WslPtyDeps> = {}, disk = distroDisk(), facts: Partial<MachineInfo> = {}, exec?: Exec) {
  const machine = fakeMachine({ env: {}, fs: disk.fs, info: { platform: 'linux', homedir: DISTRO_HOME, tmpdir: '/tmp', path: '/usr/bin:/bin', ...facts }, ...(exec === undefined ? {} : { exec }) });
  const fake = fakePtys();
  const deps: WslPtyDeps = {
    command: WSL, distro: DISTRO, machine, ptys: createPtyHost(fake.spawnPty), home: HOME, relayPort: RELAY, secret: SECRET,
    pluginDir: async (workspace) => `${ROOT}/plugins/${workspace}`, lsp: async () => undefined, hostEnv: { HOST_ONLY: 'x' }, hostCwd: HOST_CWD, ...over,
  };
  return { disk, fake, pty: createWslPty(deps) };
}

const agentSpec = (more: Partial<RunSpec> = {}): RunSpec => ({
  ptyId: 'P1', slug: 'hive-1-task', workspace: 'acme', cwd: CWD, env: { A: '1' }, prompt: { text: 'Do it.', name: 'hive-1-task' },
  agent: { id: 'claude', run: RUN }, lent: { GH_TOKEN: LENT }, ...more,
});

const flagValue = (line: string, flag: string): string | undefined => new RegExp(`${flag} '([^']*)'`).exec(line)?.[1];

test('an agent run writes its prompt and MCP config through the distro and starts under wsl.exe with distro paths', async () => {
  const { disk, fake, pty } = setup();
  await pty.spawn(agentSpec(), HANDLERS).started;
  assert.equal(disk.files.get(`${ROOT}/prompts/hive-1-task.md`), 'Do it.');
  assert.ok(disk.files.has(`${ROOT}/prompts/P1.mcp.json`));
  const [spawned] = fake.ptys;
  assert.ok(spawned);
  assert.equal(spawned.file, WSL[0]);
  assert.deepEqual(spawned.args.slice(0, 4), ['-d', DISTRO, '--exec', 'env']);
  assert.equal(spawned.args[4], `PATH=${HOME.commandShims}:/usr/bin:/bin:${DISTRO_HOME}/.local/bin`);
  assert.deepEqual(spawned.args.slice(5), ['sh', RUN_SH]);
  const line = disk.files.get(RUN_SH) ?? '';
  assert.equal(flagValue(line, '--plugin-dir'), PLUGIN);
  assert.ok(line.includes(HOME.hooksPath));
  for (const text of [line, spawned.args.join(' ')]) {
    assert.ok(!text.includes(HOST_CWD));
    assert.ok(!text.includes('\\'), 'no Windows path in the run');
  }
  assert.equal(spawned.options.cwd, HOST_CWD);
  assert.equal(disk.files.get(ENV_FILE), `PATH='${HOME.commandShims}':$PATH; export PATH\n`);
  assert.equal(spawned.options.env.CLAUDE_ENV_FILE, ENV_FILE);
});

test('the MCP config and HIVE_PORT name the relay port only', async () => {
  const { disk, fake, pty } = setup();
  await pty.spawn(agentSpec(), HANDLERS).started;
  const mcp = disk.files.get(`${ROOT}/prompts/P1.mcp.json`) ?? '';
  assert.ok(mcp.includes(`127.0.0.1:${RELAY}`));
  assert.deepEqual([...mcp.matchAll(/:(\d{2,5})\b/g)].map((m) => m[1]).filter((p) => p !== String(RELAY)), []);
  const env = fake.ptys[0]?.options.env ?? {};
  assert.equal(env.HIVE_PORT, String(RELAY));
  assert.equal(env.HIVE_SECRET_FILE, HOME.secretFile);
  assert.ok(String(env.WSLENV).split(':').includes('HIVE_PORT'));
});

test('lent values ride the env named in WSLENV, never an argv or a written file', async () => {
  const { disk, fake, pty } = setup();
  await pty.spawn(agentSpec(), HANDLERS).started;
  const spawned = fake.ptys[0];
  assert.ok(spawned);
  assert.equal(spawned.options.env.GH_TOKEN, LENT);
  assert.ok(String(spawned.options.env.WSLENV).split(':').includes('GH_TOKEN'));
  assert.ok(!spawned.args.join(' ').includes(LENT));
  assert.ok(![...disk.files.values()].some((text) => text.includes(LENT)));
});

test('a ptyId or prompt name that is not a plain name rejects with bad_name before any write', async () => {
  const { disk, fake, pty } = setup();
  await assert.rejects(pty.spawn(agentSpec({ ptyId: '../P1' }), HANDLERS).started, { code: MachineError.BAD_NAME });
  await assert.rejects(pty.spawn(agentSpec({ prompt: { text: 'x', name: 'a/b' } }), HANDLERS).started, { code: MachineError.BAD_NAME });
  assert.equal(disk.files.size, 0);
  assert.equal(fake.ptys.length, 0);
});

test('a terminal spawns the distro shell in its cwd, with no shims, prompt or env file', async () => {
  const { disk, fake, pty } = setup();
  await pty.spawn({ ptyId: 'T1', slug: 'hive-1-task', workspace: 'acme', cwd: CWD, terminal: true }, HANDLERS).started;
  const spawned = fake.ptys[0];
  assert.ok(spawned);
  assert.equal(spawned.args[4], `PATH=/usr/bin:/bin:${DISTRO_HOME}/.local/bin`);
  assert.deepEqual(spawned.args.slice(5, 7), ['sh', '-c']);
  const line = spawned.args.at(-1) ?? '';
  assert.ok(line.startsWith(`cd '${CWD}' && `));
  assert.ok(line.includes(`"\${SHELL:-sh}"`));
  assert.equal(spawned.options.env.CLAUDE_ENV_FILE, undefined);
  assert.equal(disk.files.size, 0);
});

const RULES = `${RUN_DIR}/rules/fake.md`;

// A runner with a flag, a variable and a run file of its own, standing in for Copilot's; answers every run it was given
function fakeRunner(t: TestContext): AgentRun[] {
  const seen: AgentRun[] = [];
  t.mock.method(runners.copilot, 'launch', (run: AgentRun) => {
    seen.push(run);
    return ['--fake-flag', run.runDir];
  });
  t.mock.method(runners.copilot, 'runFiles', (run: AgentRun) => [{ path: run.paths.join(run.runDir, 'rules', 'fake.md'), content: run.protocolText ?? '' }]);
  t.mock.method(runners.copilot, 'runEnv', (_server: McpServer, run: AgentRun) => ({ FAKE_RULES: run.paths.join(run.runDir, 'rules') }));
  return seen;
}
const fakeSpec = (): RunSpec => agentSpec({ agent: { id: 'copilot', run: RUN }, protocol: 'End with hive_done.' });

test('any agent\'s run writes its runner\'s files under the Hive\'s folder in the distro and starts its command with its flags and env (#1330)', async (t) => {
  const seen = fakeRunner(t);
  const { disk, fake, pty } = setup();
  await pty.spawn(fakeSpec(), HANDLERS).started;
  assert.equal(disk.files.get(RULES), 'End with hive_done.');
  assert.deepEqual(disk.writes.get(RULES), { mode: 0o600, flag: 'wx', afterRm: true });
  const [spawned] = fake.ptys;
  assert.ok(spawned);
  const line = disk.files.get(RUN_SH) ?? '';
  assert.ok(line.includes(`'copilot' '--fake-flag' '${RUN_DIR}'`), line);
  assert.equal(spawned.options.env.FAKE_RULES, `${RUN_DIR}/rules`);
  assert.ok(String(spawned.options.env.WSLENV).split(':').includes('FAKE_RULES'));
  assert.deepEqual(seen.map((run) => [run.runDir, run.paths.sep, run.pluginDir, run.hooksPath]), [[RUN_DIR, '/', PLUGIN, HOME.hooksPath]]);
});

test('the plugin folder is asked for with the run\'s agent (#1331)', async (t) => {
  fakeRunner(t);
  const asked: string[][] = [];
  const { pty } = setup({ pluginDir: async (workspace, agent) => { asked.push([workspace, agent]); return PLUGIN; } });
  await pty.spawn(fakeSpec(), HANDLERS).started;
  await pty.spawn(agentSpec({ ptyId: 'P2' }), HANDLERS).started;
  assert.deepEqual(asked, [['acme', 'copilot'], ['acme', 'claude']]);
});

test('the run\'s own folder goes with the run, and with a start that fails after its writes (#1330)', async (t) => {
  fakeRunner(t);
  const ended = setup();
  await ended.pty.spawn(fakeSpec(), HANDLERS).started;
  assert.ok(!ended.disk.removed.includes(RUN_DIR), 'kept while the run lives');
  ended.fake.ptys[0]?.exit(0);
  assert.ok(ended.disk.removed.includes(RUN_DIR));
  const failed = setup({ ptys: { ...createPtyHost(fakePtys().spawnPty), spawn: () => { throw new Error('no pty'); } } });
  await assert.rejects(failed.pty.spawn(fakeSpec(), HANDLERS).started, /no pty/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(failed.disk.removed.includes(RUN_DIR));
  assert.deepEqual([...failed.disk.files.keys()], []);
});

test('a runner that throws while it builds its argv rejects started before any write (#1330)', async (t) => {
  t.mock.method(runners.copilot, 'launch', () => { throw new Error('no roles'); });
  const { disk, fake, pty } = setup();
  await assert.rejects(pty.spawn(fakeSpec(), HANDLERS).started, /no roles/);
  assert.equal(disk.files.size, 0);
  assert.equal(disk.dirs.size, 1, 'no folder made');
  assert.equal(fake.ptys.length, 0);
});

test('a claude run writes its prompt, MCP config, protocol, env file and its line, nothing else (#1330, #1331)', async () => {
  const { disk, pty } = setup();
  await pty.spawn(agentSpec({ protocol: 'End with hive_done.' }), HANDLERS).started;
  assert.deepEqual([...disk.files.keys()].sort(), [ENV_FILE, `${ROOT}/prompts/P1.mcp.json`, `${ROOT}/prompts/P1.protocol.md`, `${ROOT}/prompts/hive-1-task.md`, RUN_SH].sort());
});

test('an agent\'s line is a private file of its run, word for word ptyCommand\'s, and the command line names only its path, which holds the pty id (#1331)', async () => {
  const { disk, fake, pty } = setup();
  await pty.spawn(agentSpec(), HANDLERS).started;
  const run: AgentRun = { ...RUN, ptyId: 'P1', cwd: CWD, port: RELAY, paths: posix, runDir: RUN_DIR, hooksPath: HOME.hooksPath, mcpPath: `${ROOT}/prompts/P1.mcp.json`, pluginDir: PLUGIN };
  const agent = { command: 'claude', argv: runners.claude.launch(run) };
  assert.equal(disk.files.get(RUN_SH), ptyCommand({ ptyId: 'P1', slug: 'hive-1-task', cwd: CWD, port: RELAY, promptPath: `${ROOT}/prompts/hive-1-task.md`, agent }));
  assert.deepEqual(disk.writes.get(RUN_SH), { mode: 0o600, flag: 'wx', afterRm: true });
  assert.ok(fake.ptys[0]?.args.join(' ').includes('P1'), 'what the boot\'s killStrays matches');
  assert.ok(!disk.removed.includes(RUN_DIR), 'kept while the run lives');
  fake.ptys[0]?.exit(0);
  assert.ok(disk.removed.includes(RUN_DIR));
});

test('a line longer than Windows takes in a command line starts as a short one (#1331)', async () => {
  const { disk, fake, pty } = setup();
  await pty.spawn(agentSpec({ agent: { id: 'claude', run: { ...RUN, extraArgs: ['x'.repeat(45_000)] } } }), HANDLERS).started;
  assert.ok((disk.files.get(RUN_SH) ?? '').length > 45_000);
  assert.ok((fake.ptys[0]?.args.join(' ').length ?? Number.POSITIVE_INFINITY) < 2_000);
});

const codexSpec = (run: Partial<RunInputs> = {}, more: Partial<RunSpec> = {}): RunSpec =>
  agentSpec({ agent: { id: 'codex', run: { ...RUN, ...run } }, protocol: 'End with hive_done.', ...more });
// The key of every -c pair of a line, in order. A marketplace is named after its folder's hash, which differs between two machines
const keysOf = (line: string): string[] => [...line.matchAll(/ -c '([^=']+)=/g)].map((m) => (m[1] ?? '').replace(/agent-hive-[0-9a-f]{8}/, 'agent-hive'));

test('a Codex run in a distro has a local run\'s -c keys, in the same order, and names the distro\'s paths alone (#1331)', async (t) => {
  const folder = await tempDir(t, 'codex-local-');
  await mkdir(join(folder, 'agents'));
  await Promise.all(Object.entries(AGENT_FILES).map(([name, text]) => writeFile(join(folder, 'agents', name), text)));
  const local: AgentRun = { ...RUN, ptyId: 'P1', cwd: '/repo', port: 4242, paths: HOST_PATHS, runDir: '/t/runs/P1', hooksPath: '/h/hooks.json', pluginDir: folder, protocolText: 'End with hive_done.' };
  const localLine = ptyCommand({ ptyId: 'P1', slug: 'hive-1-task', cwd: '/repo', port: 4242, agent: { command: 'codex', argv: runners.codex.launch(local) } });
  const { disk, pty } = setup();
  await pty.spawn(codexSpec(), HANDLERS).started;
  const line = disk.files.get(RUN_SH) ?? '';
  assert.deepEqual(keysOf(line), keysOf(localLine));
  assert.ok(keysOf(line).includes('agents.hive:planner'), keysOf(line).join(' '));
  assert.ok(line.includes(`plugins.hive@${marketplaceName(PLUGIN)}.enabled=true`), 'the marketplace of the folder the sync copied to');
  assert.ok(line.includes(`agents.hive:planner={description="planner works.",config_file="${ROOT}/plugins/.codex/acme/planner.toml"}`), line);
  assert.ok(line.includes(`projects={"${CWD}"=`));
  assert.doesNotMatch(line, /[A-Za-z]:\\/);
});

test('a Codex run gets the CODEX_HOME its plugin copy went to, by name, over the workspace\'s own; a claude run gets none (#1331)', async () => {
  const cases: [Partial<MachineInfo>, string][] = [[{}, `${DISTRO_HOME}/.codex`], [{ codexHome: '/srv/codex' }, '/srv/codex']];
  for (const [facts, expected] of cases) {
    const { fake, pty } = setup({}, distroDisk(), facts);
    await pty.spawn(codexSpec({}, { env: { CODEX_HOME: '/mine' } }), HANDLERS).started;
    const env = fake.ptys[0]?.options.env ?? {};
    assert.equal(env.CODEX_HOME, expected);
    assert.ok(String(env.WSLENV).split(':').includes('CODEX_HOME'));
  }
  const claude = setup();
  await claude.pty.spawn(agentSpec(), HANDLERS).started;
  assert.equal(claude.fake.ptys[0]?.options.env.CODEX_HOME, undefined);
});

test('a Codex copy forks through the same file (#1331)', async () => {
  const { disk, fake, pty } = setup();
  await pty.spawn(codexSpec({}, { agent: { id: 'codex', run: RUN, copy: { from: 'S0' } } }), HANDLERS).started;
  const line = disk.files.get(RUN_SH) ?? '';
  assert.ok(line.includes(`'codex' 'fork' 'S0' -c '`), line);
  assert.deepEqual(fake.ptys[0]?.args.slice(5), ['sh', RUN_SH]);
});

const copilotSpec = (more: Partial<RunSpec> = {}): RunSpec => agentSpec({ agent: { id: 'copilot', run: RUN }, protocol: 'End with hive_done.', ...more });

test('a Copilot run in a distro loads its plugin copy and the hooks plugin there, and its files and command hold no host path (#1332)', async () => {
  const { disk, fake, pty } = setup();
  await pty.spawn(copilotSpec(), HANDLERS).started;
  const line = disk.files.get(RUN_SH) ?? '';
  assert.deepEqual([...line.matchAll(/--plugin-dir '([^']*)'/g)].map((m) => m[1]), [`${ROOT}/plugins/.copilot/acme`, `${ROOT}/copilot/hooks-plugin`]);
  assert.equal(flagValue(line, '--additional-mcp-config'), `@${ROOT}/prompts/P1.mcp.json`);
  const instructions = `${RUN_DIR}/copilot-instructions`;
  assert.ok(disk.files.has(`${ROOT}/prompts/P1.mcp.json`));
  assert.match(disk.files.get(`${instructions}/hive.instructions.md`) ?? '', /End with hive_done\./);
  const env = fake.ptys[0]?.options.env ?? {};
  assert.equal(env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS, instructions);
  const texts = [...disk.files.keys(), ...disk.files.values(), ...(fake.ptys[0]?.args ?? []), ...Object.values(env).map(String)];
  assert.deepEqual(texts.filter((text) => text.includes(HOST_CWD) || /[A-Za-z]:\\/.test(text)), []);
});

test('a Copilot run and its copy get the distro\'s COPILOT_HOME, by name, over the workspace\'s own; a claude run and a terminal keep the workspace\'s (#1332)', async () => {
  const mine = { env: { COPILOT_HOME: '/mine' } };
  const cases: [Partial<MachineInfo>, string][] = [[{}, `${DISTRO_HOME}/.copilot`], [{ copilotHome: '/srv/copilot' }, '/srv/copilot'], [{ copilotHome: 'relative' }, `${DISTRO_HOME}/.copilot`]];
  for (const [facts, expected] of cases) {
    for (const spec of [copilotSpec(mine), copilotSpec({ ...mine, agent: { id: 'copilot', run: RUN, copy: { from: 'S0' } } })]) {
      const { fake, pty } = setup({}, distroDisk(), facts);
      await pty.spawn(spec, HANDLERS).started;
      const env = fake.ptys[0]?.options.env ?? {};
      assert.equal(env.COPILOT_HOME, expected);
      assert.ok(String(env.WSLENV).split(':').includes('COPILOT_HOME'));
    }
  }
  for (const spec of [agentSpec(), agentSpec(mine), { ptyId: 'T1', slug: 'hive-1-task', workspace: 'acme', cwd: CWD, terminal: true as const }]) {
    const { fake, pty } = setup();
    await pty.spawn(spec, HANDLERS).started;
    assert.equal(fake.ptys[0]?.options.env.COPILOT_HOME, spec.env?.COPILOT_HOME);
  }
});

// What the server hands over: read from the host's render, where the plugin's folder is a Windows path
const HOST_PLANNER = { name: 'hive:planner', description: 'host words', instructions: 'Read C:\\h\\plugins\\acme/skills/plan/SKILL.md', tools: ['Read'], model: 'sonnet' };

test('a run as a specialized agent carries the distro copy\'s words and body, never the host\'s, and keeps its tools and model (#1331)', async () => {
  for (const id of ['codex', 'claude'] as const) {
    const { disk, pty } = setup();
    await pty.spawn(agentSpec({ agent: { id, run: { ...RUN, specializedAgent: HOST_PLANNER } } }), HANDLERS).started;
    const line = disk.files.get(RUN_SH) ?? '';
    assert.ok(line.includes(PLANNER_BODY), `${id}: ${line}`);
    assert.ok(!line.includes('host words') && !line.includes('C:'), id);
    if (id === 'claude') assert.ok(line.includes('--tools=Read') && line.includes('"model":"sonnet"'), line);
  }
});

test('a 45,000-character agent body stays off the command line (#1331)', async () => {
  const disk = distroDisk();
  disk.plugin.set(`${PLUGIN}/agents/planner.md`, agentFile('planner', 'x'.repeat(45_000)));
  const { fake, pty } = setup({}, disk);
  await pty.spawn(codexSpec({ specializedAgent: HOST_PLANNER }), HANDLERS).started;
  assert.ok((disk.files.get(RUN_SH) ?? '').length > 45_000);
  assert.ok((fake.ptys[0]?.args.join(' ').length ?? Number.POSITIVE_INFINITY) < 2_000);
});

test('an agent the copy lacks, or a copy that cannot be read, rejects started with nothing written (#1331)', async () => {
  const gone = setup();
  const spec = agentSpec({ agent: { id: 'claude', run: { ...RUN, specializedAgent: { ...HOST_PLANNER, name: 'hive:gone' } } } });
  await assert.rejects(gone.pty.spawn(spec, HANDLERS).started, /hive:gone/);
  const unread = setup({ pluginDir: async () => '/nowhere' });
  await assert.rejects(unread.pty.spawn(codexSpec(), HANDLERS).started, { code: 'ENOENT' });
  for (const { disk, fake } of [gone, unread]) assert.deepEqual([disk.files.size, disk.dirs.size, fake.ptys.length], [0, 1, 0]);
});

test('a lent value named WSLENV or Path rejects started and leaves nothing on the disk', async () => {
  for (const name of ['WSLENV', 'Path']) {
    const { disk, fake, pty } = setup();
    await assert.rejects(pty.spawn(agentSpec({ lent: { [name]: 'x' } }), HANDLERS).started, { code: MachineError.BAD_NAME });
    assert.deepEqual([...disk.files.keys()], []);
    assert.deepEqual([...disk.dirs], [CWD]);
    assert.equal(fake.ptys.length, 0);
  }
});

test('a start that fails after its writes removes the run files it wrote', async () => {
  const fail: WslPtyDeps['ptys'] = { ...createPtyHost(fakePtys().spawnPty), spawn: () => { throw new Error('no pty'); } };
  const { disk, pty } = setup({ ptys: fail });
  await assert.rejects(pty.spawn(agentSpec({ protocol: 'End with hive_done.' }), HANDLERS).started, /no pty/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...disk.files.keys()], []);
  assert.ok(disk.removed.includes(`${ROOT}/prompts/P1.protocol.md`));
});

test('a subscribe that throws after the spawn kills the pty before started rejects', async () => {
  const fake = fakePtys();
  const host = createPtyHost(fake.spawnPty);
  const ptys: WslPtyDeps['ptys'] = { ...host, subscribe: () => { throw new Error('no subscribe'); } };
  const { pty } = setup({ ptys });
  await assert.rejects(pty.spawn(agentSpec(), HANDLERS).started, /no subscribe/);
  assert.equal(fake.ptys[0]?.killed, 1);
});

test('a leftover file is removed before the write, so the new one is made with its own mode', async () => {
  const { disk, pty } = setup();
  await pty.spawn(agentSpec(), HANDLERS).started;
  assert.deepEqual(disk.writes.get(`${ROOT}/prompts/P1.mcp.json`), { mode: 0o600, flag: 'wx', afterRm: true });
  assert.deepEqual(disk.writes.get(`${ROOT}/prompts/hive-1-task.md`), { mode: 0o600, flag: 'wx', afterRm: true });
});

test('a temp folder whose chmod fails is still removed', async () => {
  const disk = distroDisk();
  disk.fs.chmod = async (p) => { if (p.startsWith('/tmp/')) throw new Error('chmod failed'); };
  const { pty } = setup({}, disk);
  await assert.rejects(pty.spawn(agentSpec(), HANDLERS).started, /chmod failed/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(disk.removed.some((p) => p.startsWith('/tmp/') && p.endsWith('/P1')));
});

test('a kill before started resolves, whether the start succeeds or fails', async () => {
  const { fake, pty } = setup();
  const handle = pty.spawn(agentSpec(), HANDLERS);
  const killed = handle.kill();
  await handle.started;
  fake.ptys[0]?.exit(0);
  await killed;
  assert.equal(fake.ptys[0]?.killed, 1);
  const refused = pty.spawn(agentSpec({ ptyId: 'P2', cwd: '/nowhere' }), HANDLERS);
  const none = refused.kill();
  await assert.rejects(refused.started);
  assert.equal(await none, undefined);
});

test('a cwd that does not exist rejects started and spawns nothing', async () => {
  const { fake, pty } = setup();
  await assert.rejects(pty.spawn({ ptyId: 'T1', slug: 's', workspace: 'acme', cwd: '/nowhere', terminal: true }, HANDLERS).started);
  assert.equal(fake.ptys.length, 0);
});

test('exit removes the run temp folder and env file, reports once, and a kill resolves on it', async () => {
  const { disk, fake, pty } = setup();
  let exits = 0;
  const handle = pty.spawn(agentSpec(), { onExit: () => { exits += 1; }, onError: () => {} });
  await handle.started;
  const tmp = fake.ptys[0]?.options.env.TMPDIR;
  assert.ok(tmp?.startsWith('/tmp/'));
  const killed = handle.kill();
  fake.ptys[0]?.exit(0);
  fake.ptys[0]?.exit(0);
  await killed;
  assert.equal(exits, 1);
  assert.ok(tmp !== undefined && disk.removed.includes(tmp));
  assert.ok(disk.removed.includes(ENV_FILE));
  assert.equal(pty.pid('P1'), undefined);
});

// What subscribers of a pty spawned as `file` receive, over withoutConptyTitle, for the chunks it emits, then its exit when asked
function received(file: string, chunks: string[], isExit = false): string {
  const fake = fakePtys();
  const host = createPtyHost(withoutConptyTitle(fake.spawnPty));
  host.spawn('X', [file], HOST_CWD, {});
  const data: string[] = [];
  host.subscribe('X', (d) => data.push(d), () => {});
  for (const chunk of chunks) fake.ptys[0]?.emit(chunk);
  if (isExit) fake.ptys[0]?.exit(0);
  return data.join('');
}

// What a real ConPTY sends first: its screen setup, the title naming the program, then the cursor shown
const CONPTY_HEAD = '\x1b[?25l\x1b[2J\x1b[m\x1b[H';
const CONPTY_TITLE = '\x1b]0;C:\\WINDOWS\\system32\\wsl.exe\x07';

test('the ConPTY title naming wsl.exe never reaches subscribers, even split across chunks', () => {
  assert.equal(received(WSL[0] ?? 'wsl.exe', ['\x1b]0;C:\\WINDOWS\\system32\\wsl.exe\x07hello']), 'hello');
  assert.equal(received('wsl.exe', ['\x1b]0', ';C:\\Windows\\WSL.EXE', '\x1b\\', 'hi']), 'hi');
});

test('the title after ConPTY screen setup is dropped and every byte around it kept', () => {
  assert.equal(received('wsl.exe', [`${CONPTY_HEAD}${CONPTY_TITLE}\x1b[?25h$ `]), `${CONPTY_HEAD}\x1b[?25h$ `);
  assert.equal(received('wsl.exe', [CONPTY_HEAD, CONPTY_TITLE.slice(0, 9), CONPTY_TITLE.slice(9), 'ok']), `${CONPTY_HEAD}ok`);
});

test('only the first wsl.exe title goes; another pty or another title passes through', () => {
  assert.equal(received('/bin/sh', ['\x1b]0;wsl.exe\x07x']), '\x1b]0;wsl.exe\x07x');
  assert.equal(received('wsl.exe', ['\x1b]0;vim\x07x']), '\x1b]0;vim\x07x');
  assert.equal(received('wsl.exe', [CONPTY_TITLE, 'a', CONPTY_TITLE]), `a${CONPTY_TITLE}`);
  assert.equal(received('wsl.exe', ['x'.repeat(4096), CONPTY_TITLE]), `${'x'.repeat(4096)}${CONPTY_TITLE}`);
});

test('a title still open when the pty exits reaches subscribers before the exit', () => {
  assert.equal(received('wsl.exe', ['a\x1b]0;C:\\wsl.ex'], true), 'a\x1b]0;C:\\wsl.ex');
});

const LSP_DIR = `${RUN_DIR}/lsp`;
const LSP = { dir: LSP_DIR, files: [{ path: `${LSP_DIR}/.claude-plugin/plugin.json`, text: '{}' }, { path: `${LSP_DIR}/.lsp.json`, text: '{"gopls":{}}' }] };

test('a run\'s language servers are a second --plugin-dir in the run\'s own folder, written as its other files and gone with it (#1348)', async () => {
  const asked: unknown[] = [];
  const { disk, fake, pty } = setup({ lsp: async (run) => { asked.push(run); return LSP; } });
  await pty.spawn(agentSpec({ env: { PATH: '/ws/bin' } }), HANDLERS).started;
  assert.deepEqual(asked, [{ agent: 'claude', workspace: 'acme', path: `/ws/bin:${DISTRO_HOME}/.local/bin`, dir: LSP_DIR }], 'the workspace\'s own PATH');
  assert.deepEqual([...(disk.files.get(RUN_SH) ?? '').matchAll(/--plugin-dir '([^']*)'/g)].map((m) => m[1]), [PLUGIN, LSP_DIR]);
  for (const { path, text } of LSP.files) {
    assert.equal(disk.files.get(path), text);
    assert.deepEqual(disk.writes.get(path), { mode: 0o600, flag: 'wx', afterRm: true });
  }
  assert.ok(disk.dirs.has(LSP_DIR) && disk.dirs.has(`${LSP_DIR}/.claude-plugin`));
  assert.ok(!disk.removed.includes(RUN_DIR), 'kept while the run lives');
  fake.ptys[0]?.exit(0);
  assert.ok(disk.removed.includes(RUN_DIR), 'the folder that holds them');
});

test('a start that fails after its writes leaves no language-server file; a terminal asks for none (#1348)', async () => {
  const failed = setup({ lsp: async () => LSP, ptys: { ...createPtyHost(fakePtys().spawnPty), spawn: () => { throw new Error('no pty'); } } });
  await assert.rejects(failed.pty.spawn(agentSpec(), HANDLERS).started, /no pty/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...failed.disk.files.keys()], []);
  const terminal = setup({ lsp: () => assert.fail('a terminal runs no agent') });
  await terminal.pty.spawn({ ptyId: 'T1', slug: 'hive-1-task', workspace: 'acme', cwd: CWD, terminal: true }, HANDLERS).started;
});

const COMMAND: RunSpec = { ptyId: 'C1', slug: 'hive-1-task', workspace: 'acme', cwd: CWD, terminal: true, run: { command: 'make', env: {}, endTree: true } };

// `spec` started, then stopped: what the distro was asked and the errors reported, the pty killed once either way
async function stopped(spec: RunSpec, answer: () => Promise<{ stdout: string }>) {
  const asked: string[][] = [];
  const errors: string[] = [];
  const { fake, pty } = setup({}, distroDisk(), {}, async (_file, args) => {
    if (!args.includes(STOP_SCRIPT)) return { stdout: '' };
    asked.push(args);
    return answer();
  });
  const handle = pty.spawn(spec, { onExit: () => {}, onError: (message) => { errors.push(message); } });
  await handle.started;
  const killing = handle.kill();
  const [spawned] = fake.ptys;
  assert.ok(spawned);
  for (let turns = 0; turns < 100 && spawned.killed === 0; turns += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(spawned.killed, 1);
  spawned.exit(1);
  await killing;
  return { asked, errors };
}

test('a command\'s kill ends its processes in the distro by the pty id, then the pty (#971)', async () => {
  assert.deepEqual(await stopped(COMMAND, async () => ({ stdout: '' })), { asked: [['-c', STOP_SCRIPT, 'sh', 'C1']], errors: [] });
});

test('a stop that fails in the distro is reported by the distro\'s name, and the pty is killed all the same (#971)', async () => {
  const { errors } = await stopped(COMMAND, async () => { throw new Error('the helper is gone'); });
  assert.deepEqual(errors, [`processes of the command may still run in ${DISTRO}: the helper is gone`]);
});

test('an agent run, a plain terminal and a run with no endTree are killed with nothing asked of the distro (#971)', async () => {
  const { run: _run, ...terminal } = COMMAND;
  const specs: RunSpec[] = [agentSpec(), terminal, { ...COMMAND, run: { command: 'make', env: {} } }];
  for (const spec of specs) assert.deepEqual(await stopped(spec, async () => assert.fail('nothing to ask')), { asked: [], errors: [] });
});
