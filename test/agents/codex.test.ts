import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { AGENTS } from '../../src/agents.js';
import { codexRunner } from '../../src/agents/codex.js';
import { agentRoles, marketplaceName, roleFile, tomlString } from '../../src/agents/codex-home.js';
import type { AgentRun, HeadlessRun, RunMcpServer } from '../../src/agents/runner.js';
import { hookCommand, pluginSource, STOP_HOOK_TIMEOUT_S } from '../../src/hooks-settings.js';
import { renderedPlugin } from '../rendered-plugin.js';
import { shimPath } from '../../src/shim.js';
import { ptyCommand } from '../../src/spawn.js';
import type { HookPayload, LaunchArg } from '../../src/types.js';
import { SECRET } from '../secret-client.js';
import { codexHook, CODEX_TURN, QUESTION, SUBAGENT } from '../fixtures/codex-hooks.js';
import { tempDir } from '../temp-dir.js';
import { assertMode } from '../posix-only.js';
import { fakeMachine, HOST_PATHS, machineWith } from '../fake-machine.js';

// Codex's argv, word for word (#927, finding.codex-surface §1, §5, §6, §7, §13): every Hive setting is a `-c key=value` pair, the trust
// bypass, the agent's own args, the model; the prompt is ptyCommand's last word, as Claude's.
const PTY = 'c0dec0de-0000-4000-8000-000000000001';
const ID = '01a12d45-1dff-7000-8000-000000000001';
const CWD = '/repo/.hive/worktrees/hive-1-task';
const PROMPT = '/h/prompts/hive-1-task.md';
const PROTOCOL = 'Call hive_done when "done".\nA path: C:\\work\\x\tand a tab.';
const PLUGIN_FOLDER = await renderedPlugin({ after }); // #316, #416: a run's roles are read from its own rendered folder, never from assets/plugin
const RUN: AgentRun = { ptyId: PTY, cwd: CWD, port: 4242, paths: HOST_PATHS, runDir: '/t/hive-runs/1', withHive: true, hooksPath: '/h/hooks.json', pluginDir: PLUGIN_FOLDER, extraArgs: [], external: [] };

const hook = (event: string): LaunchArg => ['-c', `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(hookCommand(4242))}}]}]`];
const STOP: LaunchArg = ['-c', `hooks.Stop=[{hooks=[{type="command",command=${JSON.stringify(hookCommand(4242, STOP_HOOK_TIMEOUT_S))},timeout=${STOP_HOOK_TIMEOUT_S}}]}]`];
const HOOKS: LaunchArg[] = [hook('SessionStart'), hook('UserPromptSubmit'), hook('PreToolUse'), hook('PostToolUse'), hook('PermissionRequest'), STOP, hook('SessionEnd')];
const MCP: LaunchArg[] = [
  ['-c', 'mcp_servers.hive.url="http://127.0.0.1:4242/hooks/mcp"'],
  ['-c', `mcp_servers.hive.http_headers={"x-hive-pty"="${PTY}"}`],
  ['-c', 'mcp_servers.hive.env_http_headers={"x-hive-secret"="HIVE_MCP_SECRET"}'],
  ['-c', 'mcp_servers.hive.default_tools_approval_mode="approve"'],
];
const PROTOCOL_ARG: LaunchArg = ['-c', `developer_instructions=${JSON.stringify(PROTOCOL)}`];
const FORM_FEATURE: LaunchArg = ['-c', 'features.default_mode_request_user_input=true']; // #1284
const STARTUP: LaunchArg[] = [['-c', 'check_for_update_on_startup=false'], ['-c', 'allow_login_shell=false'], FORM_FEATURE, ['-c', `projects={"${CWD}"={trust_level="trusted"}}`]];
// #934, #316: the skills as the render copied the run's folder into Codex's cache, then one role per agent of that folder
const MARKETPLACE = marketplaceName(PLUGIN_FOLDER);
const PLUGIN: LaunchArg = ['-c', `plugins.hive@${MARKETPLACE}.enabled=true`];
const AGENT_NAMES = ['architect', 'benchmark-reviewer', 'code-reviewer', 'decomposition-reviewer', 'design-reviewer', 'designer', 'plan-reviewer', 'planner', 'security-reviewer', 'spec-reviewer', 'system-design-reviewer', 'system-designer', 'tdd', 'template-reviewer'];
const ROLES: LaunchArg[] = agentRoles(PLUGIN_FOLDER).map((role) => ['-c', `agents.hive:${role.name}={description=${JSON.stringify(role.description)},config_file=${tomlString(roleFile(PLUGIN_FOLDER, role.name))}}`]);
const HIVE_PLUGIN: LaunchArg[] = [PLUGIN, ...ROLES];
const TAIL = ['--dangerously-bypass-hook-trust', '--sandbox', 'workspace-write', '-m', 'gpt-5.6-terra'];
const STAGE_RUN: AgentRun = { ...RUN, protocolText: PROTOCOL, model: 'gpt-5.6-terra', extraArgs: ['--sandbox', 'workspace-write'] };
const FROM = '01a12d45-1dff-7000-8000-000000000002'; // the source session a copy forks (#933)

test('a new stage run: the hooks, the MCP server, the protocol, the startup switches, the trust bypass, the agent\'s args, the model; never the Hive\'s id (#927)', () => {
  const argv = codexRunner.launch({ ...STAGE_RUN, session: { id: ID, resume: false } });
  assert.deepEqual(argv, [...HOOKS, ...MCP, ...HIVE_PLUGIN, PROTOCOL_ARG, ...STARTUP, ...TAIL]);
  assert.equal(JSON.stringify(argv).includes(ID), false, 'Codex picks its own session id (finding §3)');
});

test('every Codex launch, resume and copy passes allow_login_shell=false, so its command shell keeps the command shims first on PATH (#800)', () => {
  const flag: LaunchArg = ['-c', 'allow_login_shell=false'];
  const argvs = [codexRunner.launch(STAGE_RUN), codexRunner.launch({ ...STAGE_RUN, session: { id: ID, resume: true } }), codexRunner.copy(RUN, FROM, 'copy') ?? []];
  for (const argv of argvs) assert.ok(argv.some((arg) => isDeepStrictEqual(arg, flag)));
});

test('every Codex launch, resume and copy turns its question form on; a headless run, with nobody to answer, does not (#1284)', () => {
  const argvs = [codexRunner.launch(STAGE_RUN), codexRunner.launch({ ...STAGE_RUN, session: { id: ID, resume: true } }), codexRunner.copy(RUN, FROM, 'copy') ?? []];
  for (const argv of argvs) assert.ok(argv.some((arg) => isDeepStrictEqual(arg, FORM_FEATURE)));
  assert.equal(codexRunner.headless({ dir: '/t', schema: '{}', schemaPath: '/t/schema.json', answerPath: '/t/answer.txt', paths: HOST_PATHS }).some((word) => word.includes('default_mode_request_user_input')), false);
});

test('a resume is `resume <id>` followed by the same overrides (#927)', () => {
  assert.deepEqual(codexRunner.launch({ ...STAGE_RUN, session: { id: ID, resume: true } }), ['resume', ID, ...HOOKS, ...MCP, ...HIVE_PLUGIN, PROTOCOL_ARG, ...STARTUP, ...TAIL]);
});

test('a run with the roles its machine read names those, with their files in its own path flavour, and reads no disk (#1331)', () => {
  const pluginDir = '/home/u/plugins/acme'; // on no lane's disk: a read of it would throw
  const argv = codexRunner.launch({ ...RUN, paths: posix, pluginDir, roles: [{ name: 'planner', description: 'Plans "it".' }] });
  const roles = argv.filter((arg) => typeof arg !== 'string' && arg[1].startsWith('agents.'));
  assert.deepEqual(roles, [['-c', 'agents.hive:planner={description="Plans \\"it\\".",config_file="/home/u/plugins/.codex/acme/planner.toml"}']]);
  assert.throws(() => codexRunner.launch({ ...RUN, paths: posix, pluginDir }), { code: 'ENOENT' }, 'with none it reads its folder, as a local run does');
});

test('no model has no -m, no protocol text no developer_instructions, and a run without the Hive\'s server no mcp_servers.hive key (#927)', () => {
  const argv = codexRunner.launch({ ...RUN, withHive: false });
  assert.deepEqual(argv, [...HOOKS, ...HIVE_PLUGIN, ...STARTUP, '--dangerously-bypass-hook-trust']);
  assert.equal(argv.flat().some((word) => word.startsWith('mcp_servers.hive')), false);
});

test('the MCP secret is in the run\'s env, never in an argv word; a run without the Hive\'s server gets none (#927)', () => {
  const server = { port: 4242, ptyId: PTY, secret: SECRET, withHive: true, external: [] };
  assert.deepEqual(codexRunner.runEnv(server, RUN), { HIVE_MCP_SECRET: SECRET });
  assert.deepEqual(codexRunner.runEnv({ ...server, withHive: false }, RUN), {});
  assert.equal(JSON.stringify(codexRunner.launch(STAGE_RUN)).includes(SECRET), false);
});

test('tomlString writes a TOML basic string: quotes, backslashes, newlines, tabs and DEL round-trip through JSON.parse (#927)', () => {
  const text = 'say "hi"\\ there\nnext\tline\u007f end';
  const rendered = tomlString(text);
  assert.equal(JSON.parse(rendered), text);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching the raw control characters TOML refuses is the point
  assert.doesNotMatch(rendered, /[\u0000-\u0008\u000a-\u001f\u007f]/, 'TOML refuses these unescaped');
});

test('the command line runs codex quoted with every override quoted whole and the prompt last (#927, #633)', () => {
  const line = ptyCommand({ ptyId: PTY, slug: 'hive-1-task', cwd: CWD, port: 4242, promptPath: PROMPT, agent: { command: 'codex', argv: codexRunner.launch(STAGE_RUN) } });
  assert.ok(line.startsWith(`cd '${CWD}' && HIVE_PTY_ID=${PTY} HIVE_PORT=4242 'codex' -c 'hooks.SessionStart=[{hooks=[{type="command",command="curl -sf -m 30 -X POST http://127.0.0.1:4242/hooks/event `), line);
  assert.ok(line.includes(` '--dangerously-bypass-hook-trust' '--sandbox' 'workspace-write' '-m' 'gpt-5.6-terra' "$(cat '${PROMPT}')"; curl `), line);
});

test('a copy is `fork <from>` followed by the same overrides, the trust bypass and the agent\'s args: no -m, no name, never the Hive\'s placeholder id (#933)', () => {
  const argv = codexRunner.copy({ ...STAGE_RUN, session: { id: ID, resume: false } }, FROM, 'no dois');
  assert.deepEqual(argv, ['fork', FROM, ...HOOKS, ...MCP, ...HIVE_PLUGIN, PROTOCOL_ARG, ...STARTUP, '--dangerously-bypass-hook-trust', '--sandbox', 'workspace-write']);
  assert.equal(JSON.stringify(argv).includes(ID), false, 'Codex picks the fork\'s id (finding §7)');
  assert.equal(JSON.stringify(argv).includes('no dois'), false, 'codex fork has no name flag: the Hive\'s entry carries it');
});

test('a local copy (no Hive server) forks with no mcp_servers.hive key (#933)', () => {
  const argv = codexRunner.copy({ ...RUN, withHive: false }, FROM);
  assert.deepEqual(argv, ['fork', FROM, ...HOOKS, ...HIVE_PLUGIN, ...STARTUP, '--dangerously-bypass-hook-trust']);
  assert.equal(argv?.flat().some((word) => word.startsWith('mcp_servers.hive')), false);
});

const LOCAL = fakeMachine({ env: {} });

test('Codex\'s stray pattern is the pty id; a clear has no argv (it is /clear typed in the session); its rollouts are no per-cwd dir (#927, #929, #933)', async (t) => {
  assert.equal(codexRunner.strayPattern(PTY), PTY);
  assert.equal(codexRunner.clear(RUN), undefined);
  assert.deepEqual([codexRunner.hostEnv, codexRunner.mcpConfig({ port: 4242, ptyId: PTY, secret: SECRET, withHive: true, external: [] }), codexRunner.lspPlugin({})], [['HIVE_MCP_SECRET', 'HIVE_MCP_TOKEN_*'], '', []]);
  assert.equal(codexRunner.transcriptDir(LOCAL, '/repo'), undefined, 'no per-cwd dir: removal and copy find nothing there (#929)');
  assert.equal(codexRunner.ownsTranscript(machineWith({ codexHome: '/codex-home' }), join('/codex-home', 'sessions', '2026', '10', '12', `rollout-x-${ID}.jsonl`), '/repo', ID), true);
  await assert.rejects(codexRunner.readTurn(LOCAL, '/x.jsonl'));
  assert.deepEqual([await codexRunner.countMessages(LOCAL, '/x.jsonl'), codexRunner.statusLimits({}, 0)], [0, undefined]);
  assert.equal(await codexRunner.planLimits(), undefined, 'no machine has Codex: no reading, and never the host\'s by default (#1334)');
  await assert.rejects(codexRunner.planLimits({ machine: machineWith({ codexHome: await tempDir(t, 'codex-') }) }), { message: 'no Codex rollout found' }); // #557
});

test('prepareHome writes the codex shim and removes the old <home>/codex/agents; it prepares no plugin folder, since every run loads its workspace\'s render (#932, #317)', async (t) => {
  const home = await tempDir(t, 'home-');
  const codex = await tempDir(t, 'codex-');
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codex;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  await mkdir(join(home, 'codex', 'agents'), { recursive: true });
  await writeFile(join(home, 'codex', 'agents', 'tdd.toml'), 'old');
  await codexRunner.prepareHome(home, 4242, false, { platform: process.platform, sh: '/bin/sh' });
  const path = shimPath(home, AGENTS.codex);
  await assertMode(t, path, 0o755); // win32: no POSIX mode bits
  assert.match(await readFile(path, 'utf8'), /^cli=codex$/m);
  await assert.rejects(stat(join(home, 'codex', 'agents')), { code: 'ENOENT' });
  assert.equal(existsSync(join(home, '.codex')), false, 'no fallback roles');
  assert.deepEqual(await readdir(codex), [], 'nothing in Codex\'s home');
});

test('a PermissionRequest becomes the permission_prompt Notification the reducer reads, its description the question (#928, finding §4)', () => {
  const request = CODEX_TURN.PermissionRequest;
  assert.deepEqual(codexRunner.hookPayload(request), { ...request, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: QUESTION });
});

test('a PermissionRequest with no usable description asks with its tool name, and with neither with permission_prompt (#928)', () => {
  const asked = (fields: object): string | undefined => codexRunner.hookPayload(codexHook('PermissionRequest', fields))?.message;
  for (const input of [{ command: 'gh pr create' }, { description: '' }, { description: 42 }, 'gh pr create', null, [QUESTION]]) {
    assert.equal(asked({ tool_name: 'Bash', tool_input: input }), 'Bash', JSON.stringify(input));
  }
  for (const name of [undefined, '', 7]) assert.equal(asked({ tool_name: name, tool_input: {} }), 'permission_prompt', String(name));
});

test('a subagent\'s hook is dropped whatever its event, but its PermissionRequest still asks the user (#928, finding §11)', () => {
  for (const payload of Object.values(CODEX_TURN).filter((p) => p.hook_event_name !== 'PermissionRequest')) {
    assert.equal(codexRunner.hookPayload(codexHook(payload.hook_event_name, { ...payload, ...SUBAGENT })), undefined, payload.hook_event_name);
  }
  const subagentAsks = codexRunner.hookPayload(codexHook('PermissionRequest', { ...CODEX_TURN.PermissionRequest, ...SUBAGENT }));
  assert.deepEqual([subagentAsks?.hook_event_name, subagentAsks?.message], ['Notification', QUESTION]);
  for (const agentId of ['', 42, null]) {
    assert.equal(codexRunner.hookPayload(codexHook('Stop', { agent_id: agentId }))?.hook_event_name, 'Stop', `${String(agentId)}: not a subagent's id`);
  }
});

test('SessionEnd is dropped: the pty\'s exit ends the run, and Codex sends one with reason=other on /clear (#928, finding §8)', () => {
  for (const reason of ['other', 'clear', 'logout']) assert.equal(codexRunner.hookPayload(codexHook('SessionEnd', { reason })), undefined, reason);
});

test('SessionStart, UserPromptSubmit, PreToolUse, PostToolUse and Stop reach the reducer as Codex sent them (#928, finding §1)', () => {
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'] as const) {
    assert.equal(codexRunner.hookPayload(CODEX_TURN[event]), CODEX_TURN[event], event);
  }
});

test('Codex\'s question form is marked with its questions; the one that returns before the answer is not (#1284)', () => {
  const tool_input = { questions: [{ id: 'base', header: 'Base', question: 'Which base?', options: [] }] };
  for (const event of ['PreToolUse', 'PostToolUse']) {
    assert.equal(codexRunner.hookPayload(codexHook(event, { tool_name: 'request_user_input', tool_input }))?.form, 'Which base?', event);
    const early = codexHook(event, { tool_name: 'request_user_input_async', tool_input });
    assert.equal(codexRunner.hookPayload(early), early, `${event}: its hooks do not tell when it was answered`);
  }
});

test('a forged body never throws: odd event names, tool inputs, tool names and agent ids are read as unknown (#928)', () => {
  const forged: HookPayload[] = [
    codexHook('Stop', { hook_event_name: 42 }),
    codexHook('PermissionRequest', { tool_input: { description: { toString: null } } }),
    codexHook('PermissionRequest', { tool_name: ['x'], tool_input: 'y' }),
    codexHook('Stop', { agent_id: { id: 'x' } }),
  ];
  for (const body of forged) assert.doesNotThrow(() => codexRunner.hookPayload(body), JSON.stringify(body));
});

test('every run enables the Hive\'s plugin by a dotted key and names one hive:<name> role per agent, word for word; never the whole plugins table (#934)', () => {
  assert.deepEqual(ROLES.map(([, pair]) => pair.slice('agents.hive:'.length, pair.indexOf('='))), AGENT_NAMES);
  assert.deepEqual(ROLES[0], ['-c', `agents.hive:architect={description="Weighs the approaches to an architectural change before its spec is written. Dispatched by /hive:spec on its architectural path, before the first round of questions, with the task as data, the decisions already closed and the files the change starts from. Returns the approaches worth choosing between, with their trade-offs, and one recommendation; never writes files.",config_file=${tomlString(roleFile(PLUGIN_FOLDER, 'architect'))}}`]);
  for (const run of [STAGE_RUN, { ...RUN, withHive: false }]) {
    const words = codexRunner.launch(run).flat();
    assert.ok(words.includes(PLUGIN[1]), 'a local run too, as Claude\'s --plugin-dir');
    assert.equal(words.some((word) => word.startsWith('plugins=') || word.startsWith('agents=')), false, 'a whole table replaces the user\'s');
  }
});

test('the run\'s plugin folder names its marketplace and its roles: another workspace\'s folder is another marketplace with roles of its own (#934, #316)', async (t) => {
  const other = join(await tempDir(t, 'home-'), 'plugins', 'b');
  await cp(pluginSource(), other, { recursive: true });
  const words = codexRunner.launch({ ...RUN, pluginDir: other }).flat();
  assert.notEqual(marketplaceName(other), MARKETPLACE);
  assert.ok(words.includes(`plugins.hive@${marketplaceName(other)}.enabled=true`));
  assert.ok(words.some((word) => word.startsWith('agents.hive:tdd=') && word.endsWith(`config_file=${tomlString(join(dirname(other), '.codex', 'b', 'tdd.toml'))}}`)));
});

// The text of a launch's developer_instructions override, as Codex reads the TOML string
const developerText = (run: AgentRun): string | undefined =>
  codexRunner.launch(run).flatMap((arg) => (typeof arg !== 'string' && arg[1].startsWith('developer_instructions=') ? [JSON.parse(arg[1].slice('developer_instructions='.length)) as string] : []))[0];

test('a specialized agent\'s instructions follow the protocol after a blank line in developer_instructions; a run with no protocol has them alone (#257)', () => {
  const designer = { name: 'hive:designer', description: 'Designs.', instructions: 'You design.\nWith "care".' };
  assert.equal(developerText({ ...STAGE_RUN, specializedAgent: designer }), `${PROTOCOL}\n\n${designer.instructions}`);
  assert.equal(developerText({ ...RUN, withHive: false, specializedAgent: designer }), designer.instructions);
  assert.equal(developerText(STAGE_RUN), PROTOCOL, 'no agent: the protocol alone, as before');
  assert.equal(developerText(RUN), undefined);
});

const HEADLESS: HeadlessRun = { dir: '/t', schema: '{"type":"object"}', schemaPath: '/t/schema.json', answerPath: '/t/answer.txt', paths: HOST_PATHS };

test('the headless run is exec in a read-only sandbox, no session kept, none of the user config (so none of its MCP servers), the schema and the -o file; -m only when given; the prompt on stdin (#330)', () => {
  const head = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--output-schema', '/t/schema.json', '-o', '/t/answer.txt'];
  assert.deepEqual(codexRunner.headless(HEADLESS), [...head, '-']);
  assert.deepEqual(codexRunner.headless({ ...HEADLESS, model: 'gpt-5' }), [...head, '-m', 'gpt-5', '-']);
});

// #877: `codex exec --help` says --ignore-rules skips "user or project execpolicy `.rules` files", not AGENTS.md. Probed with codex-cli 0.162.1
// on 2026-10-21 (a scratch git repo whose AGENTS.md says to answer PINEAPPLE): both with and without the flag the answer was PINEAPPLE. So
// the flag leaves AGENTS.md in, and an evaluation run keeps it, as every headless run does
test('a headless run in a worktree is exec -C there, the sandbox read-only, no git-repo skip, rules still ignored; the repository\'s AGENTS.md is read (#877)', () => {
  const inWorktree = ['exec', '--sandbox', 'read-only', '-C', '/w', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--output-schema', '/t/schema.json', '-o', '/t/answer.txt', '-'];
  assert.deepEqual(codexRunner.headless({ ...HEADLESS, cwd: '/w', readOnlyTools: true }), inWorktree);
});

test("headlessAnswer reads Codex's -o file, never its stdout; a missing or blank file is no answer (#330)", () => {
  assert.equal(codexRunner.headlessAnswer('progress lines', '{"from":1,"to":1,"text":"x"}\n'), '{"from":1,"to":1,"text":"x"}');
  assert.equal(codexRunner.headlessAnswer('{"from":1}', undefined), undefined);
  assert.equal(codexRunner.headlessAnswer('', '  \n'), undefined);
});

test('a headless run\'s prompt goes to Codex as it is, the schema rides --output-schema; nothing is added to its env (#877)', () => {
  assert.equal(codexRunner.headlessPrompt('the prompt', HEADLESS.schema), 'the prompt');
  assert.deepEqual(codexRunner.headlessEnv(HEADLESS), {});
});

const EXTERNAL: RunMcpServer[] = [
  { name: 'playwright', command: 'npx', args: ['@playwright/mcp@latest', '--headless'] },
  { name: 'github', url: 'https://api.githubcopilot.com/mcp/', header: { name: 'Authorization', value: 'Bearer t0k' } },
  { name: 'figma', url: 'http://127.0.0.1:3845/mcp' },
];
const EXTERNAL_ARGS: LaunchArg[] = [
  ['-c', 'mcp_servers.playwright.command="npx"'],
  ['-c', 'mcp_servers.playwright.args=["@playwright/mcp@latest","--headless"]'],
  ['-c', 'mcp_servers.github.url="https://api.githubcopilot.com/mcp/"'],
  ['-c', 'mcp_servers.github.env_http_headers={"Authorization"="HIVE_MCP_TOKEN_1"}'],
  ['-c', 'mcp_servers.figma.url="http://127.0.0.1:3845/mcp"'],
];

test('each external server follows the Hive\'s as -c overrides, with or without the Hive\'s server; its header value is only in the run\'s env (#333)', () => {
  assert.deepEqual(codexRunner.launch({ ...STAGE_RUN, external: EXTERNAL }), [...HOOKS, ...MCP, ...EXTERNAL_ARGS, ...HIVE_PLUGIN, PROTOCOL_ARG, ...STARTUP, ...TAIL]);
  assert.deepEqual(codexRunner.launch({ ...RUN, withHive: false, external: EXTERNAL }), [...HOOKS, ...EXTERNAL_ARGS, ...HIVE_PLUGIN, ...STARTUP, '--dangerously-bypass-hook-trust']);
  const server = { port: 4242, ptyId: PTY, secret: SECRET, withHive: true, external: EXTERNAL };
  assert.deepEqual(codexRunner.runEnv(server, RUN), { HIVE_MCP_SECRET: SECRET, HIVE_MCP_TOKEN_1: 'Bearer t0k' });
  assert.deepEqual(codexRunner.runEnv({ ...server, withHive: false }, RUN), { HIVE_MCP_TOKEN_1: 'Bearer t0k' });
  assert.equal(JSON.stringify(codexRunner.launch({ ...STAGE_RUN, external: EXTERNAL })).includes('t0k'), false);
});

test('a headless run outside a repository adds --skip-git-repo-check after -C and changes nothing else (#474)', () => {
  const inRepo = codexRunner.headless({ ...HEADLESS, cwd: '/r' });
  const outside = codexRunner.headless({ ...HEADLESS, cwd: '/r', outsideRepo: true });
  const at = inRepo.indexOf('-C');
  assert.deepEqual(outside, [...inRepo.slice(0, at + 2), '--skip-git-repo-check', ...inRepo.slice(at + 2)]);
});

// The roles are read from the host's disk at launch, so the folder is a real one; the mark shows whose join named each role's file
test('each role\'s file is named with the run\'s paths, not the host\'s (#1330)', () => {
  const marked = { ...HOST_PATHS, join: (...parts: string[]) => `marked:${HOST_PATHS.join(...parts)}` };
  const roles = codexRunner.launch({ ...RUN, paths: marked }).flat().filter((word) => word.startsWith('agents.hive:'));
  assert.equal(roles.length, AGENT_NAMES.length);
  for (const role of roles) assert.ok(role.includes('config_file="marked:'), role);
});
