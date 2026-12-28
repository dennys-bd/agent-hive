import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, chmod, copyFile, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import pty from 'node-pty';
import { AGENTS } from '../src/agents.js';
import { envValue, resolveExec } from '../src/exec-path.js';
import { posixShell } from '../src/posix-shell.js';
import { capturedReply, installShim, refusedReply, renderShim, resumeOf, shimCmdPath, shimDir, shimInstall, shimPath, type ShimAgent, type ShimResume } from '../src/shim.js';
import { runners } from '../src/agents/registry.js';
import { SECRET_HEADER } from '../src/secret.js';
import { AGENT_IDS, type AgentId } from '../src/types.js';
import { SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';
import { assertMode, MSYS_TTY } from './posix-only.js';
import { HOST_PATHS } from './fake-machine.js';
import { NO_PTY } from './no-sandbox.js';

const run = promisify(execFile);
// #876: the shim in a pty of its own, as inTerminal (test/command-shim-rig.ts) runs the command shim: its stdin is a terminal, as in a Hive one
const inPty = (file: string, args: readonly string[], env: Record<string, string>, cwd?: string): Promise<void> =>
  new Promise((resolve) => { pty.spawn(posixShell().shell, [file, ...args], { env, cwd, cols: 200, rows: 10 }).onExit(() => resolve()); });
const RUN_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
// The register's reply as the server writes it (#876): the run id, the count of env lines, those NAME=value lines, then the args
const answer = (args: readonly string[], env: readonly string[] = []): string => [RUN_ID, String(env.length), ...env, ...args].join('\n');
const INSTALL = { platform: 'darwin', sh: '/bin/sh' } as const; // a POSIX home: no .cmd twin
// The POSIX shim run straight with a #!/bin/sh fake CLI, a symlink and chmod: on Windows the shim runs under sh.exe through its .cmd twin (#645)
const POSIX_ONLY = { skip: process.platform === 'win32' && 'POSIX: execs the shim and a #!/bin/sh fake directly; Windows reaches it through its .cmd twin, tested below' };
const ON_WINDOWS = { skip: process.platform !== 'win32' && 'Windows only: runs the .cmd twin through cmd.exe and Git\'s sh.exe, on the Windows lane', timeout: 60_000 };
// A fake agent CLI: its HIVE_PTY_ID, its HIVE_MCP_SECRET when it has one (#932), its HIVE_TEST_ENV when the reply set it (#876), then its
// argv, one per line, into $OUT
const FAKE_CLI = `#!/bin/sh
{ printf '%s\\n' "pty=$HIVE_PTY_ID"; [ -z "\${HIVE_MCP_SECRET+set}" ] || printf '%s\\n' "mcp=$HIVE_MCP_SECRET"; [ -z "\${HIVE_TEST_ENV+set}" ] || printf '%s\\n' "env=$HIVE_TEST_ENV"; [ $# -eq 0 ] || printf '%s\\n' "$@"; } > "$OUT"
`;

interface Seen { url: string; secret?: string; pty?: string }
interface Hive { seen: Seen[]; forms: Record<string, string>[]; args: string[][]; port: number }

// A Hive that answers the register with `answer` and anything else with 200, recording every request and each register's posted form (#932)
async function fakeHive(t: TestContext, answer: { status: number; body: string }): Promise<Hive> {
  const seen: Seen[] = [];
  const forms: Record<string, string>[] = [];
  const args: string[][] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    req.on('end', () => {
      const header = (name: string): string | undefined => (typeof req.headers[name] === 'string' ? req.headers[name] : undefined);
      seen.push({ url: req.url ?? '', secret: header('x-hive-secret'), pty: header('x-hive-pty') });
      const isRegister = req.url?.startsWith('/hooks/terminals/') === true;
      if (isRegister) {
        const params = new URLSearchParams(body);
        forms.push(Object.fromEntries([...params].filter(([key]) => key !== 'arg')));
        args.push(params.getAll('arg')); // #347: one field per user arg, in order
      }
      res.writeHead(isRegister ? answer.status : 200, { 'content-type': 'text/plain' });
      res.end(isRegister ? answer.body : '');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  return { seen, forms, args, port: typeof address === 'object' && address !== null ? address.port : 0 };
}

// The agent's shim installed in a home of its own, the fake CLI in a dir after it on PATH, a secret file and a terminal's env
async function shimmed(t: TestContext, port: number, extraEnv: Record<string, string> = {}, agent: ShimAgent = AGENTS.claude, tty = false): Promise<(...args: string[]) => Promise<string[]>> {
  const home = await tempDir(t, 'home-');
  const real = join(home, 'real');
  await mkdir(real);
  await writeFile(join(real, agent.command), FAKE_CLI);
  await chmod(join(real, agent.command), 0o755);
  await installShim(home, agent, INSTALL);
  const secretFile = join(home, 'hive.secret');
  await writeFile(secretFile, `${SECRET_HEADER}: ${SECRET}\n`); // the daemon's own format (daemon-files.ts)
  const out = join(home, 'out');
  // a second dir before the real one holding a link to the shim: the loop must skip it as the same file, not recurse into itself
  const linked = join(home, 'linked');
  await mkdir(linked);
  await symlink(shimPath(home, agent), join(linked, agent.command));
  // and a folder named as the command, which the shell's own lookup skips; HOME is this one, for a test's .curlrc
  await mkdir(join(home, 'decoy', agent.command), { recursive: true });
  const env = { HOME: home, PATH: `${join(home, 'bin')}:${linked}:${join(home, 'decoy')}:${real}:/usr/bin:/bin`, HIVE_PTY_ID: 'T1', HIVE_PORT: String(port), HIVE_SECRET_FILE: secretFile, OUT: out, ...extraEnv };
  return async (...args) => {
    await (tty ? inPty(shimPath(home, agent), args, env, extraEnv.PWD) : run(shimPath(home, agent), args, { env, cwd: extraEnv.PWD }));
    return (await readFile(out, 'utf8')).trimEnd().split('\n');
  };
}

test('a new conversation registers with the Hive, runs the real claude with the Hive\'s args before the user\'s and the run id as HIVE_PTY_ID, then reports its exit (#696)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--session-id', 'S1', '--settings', '/h/hooks.json']) });
  const claude = await shimmed(t, hive.port);
  assert.deepEqual(await claude('fix the bug', "it's broken"), [`pty=${RUN_ID}`, '--session-id', 'S1', '--settings', '/h/hooks.json', 'fix the bug', "it's broken"]);
  assert.deepEqual(hive.seen, [
    { url: '/hooks/terminals/T1/session', secret: SECRET, pty: undefined },
    { url: '/hooks/exit', secret: SECRET, pty: RUN_ID },
  ]);
});

test('the reply is never evaluated: an arg with spaces, quotes or a command substitution reaches claude as one literal arg (#696)', POSIX_ONLY, async (t) => {
  const tricky = ['/h/a dir/hooks.json', "it's", '$(touch pwned)', '`id`', '"; exit 3; "'];
  const hive = await fakeHive(t, { status: 200, body: answer(tricky) });
  const claude = await shimmed(t, hive.port);
  assert.deepEqual(await claude('go'), [`pty=${RUN_ID}`, ...tricky, 'go']);
  await assert.rejects(access('pwned'), 'nothing in the reply ran');
});

test('a proxy in the env never sees the register nor the exit report: both go straight to 127.0.0.1 (#696)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--session-id', 'S1']) });
  const dead = 'http://127.0.0.1:9';
  const claude = await shimmed(t, hive.port, { http_proxy: dead, HTTP_PROXY: dead, ALL_PROXY: dead, all_proxy: dead });
  assert.deepEqual(await claude('hi'), [`pty=${RUN_ID}`, '--session-id', 'S1', 'hi']);
  assert.deepEqual(hive.seen.map((s) => s.url), ['/hooks/terminals/T1/session', '/hooks/exit']);
});

test('a ~/.curlrc never applies to the shim\'s curl: a --trace there writes no file with the secret header (#800)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--session-id', 'S1']) });
  const home = await tempDir(t, 'curlrc-');
  const trace = join(home, 'trace');
  await writeFile(join(home, '.curlrc'), `trace = "${trace}"\n`);
  const claude = await shimmed(t, hive.port, { HOME: home });
  assert.deepEqual(await claude('hi'), [`pty=${RUN_ID}`, '--session-id', 'S1', 'hi']);
  assert.deepEqual([hive.seen.length, existsSync(trace)], [2, false]);
});

test('capturedReply answers the run id, the count of env lines, each NAME=value, then one arg per line; a line break or a bad name refuses it (#696, #876)', () => {
  assert.equal(capturedReply(RUN_ID, [['COPILOT_AUTO_UPDATE', 'false'], ['DIRS', '/t/a b']], ['--settings', '/h/a b.json']),
    `${RUN_ID}\n2\nCOPILOT_AUTO_UPDATE=false\nDIRS=/t/a b\n--settings\n/h/a b.json`);
  assert.equal(capturedReply(RUN_ID, [], ['--x']), `${RUN_ID}\n0\n--x`, 'no env: a count of 0');
  assert.equal(capturedReply(RUN_ID, [], ['--x', 'two\nlines']), undefined);
  assert.equal(capturedReply(RUN_ID, [], ['cr\r']), undefined);
  assert.equal(capturedReply(RUN_ID, [['A', 'two\nlines']], []), undefined, 'a value would start a forged line');
  for (const name of ['1A', 'A-B', 'A B', '']) assert.equal(capturedReply(RUN_ID, [[name, 'x']], []), undefined, `name ${name}`);
});

test('the reply\'s env lines reach the real CLI\'s env as data, never evaluated, and its args start right after them, in order (#876)', POSIX_ONLY, async (t) => {
  const value = 'a b $(touch pwned) `id` "q"';
  const hive = await fakeHive(t, { status: 200, body: answer(['--settings', '/h/hooks.json'], [`HIVE_TEST_ENV=${value}`, 'OTHER=x=y']) });
  const claude = await shimmed(t, hive.port);
  assert.deepEqual(await claude('go'), [`pty=${RUN_ID}`, `env=${value}`, '--settings', '/h/hooks.json', 'go']);
  await assert.rejects(access('pwned'), 'nothing in the env lines ran');
});

test('a reply whose line 2 is not a decimal count runs the real CLI as typed (#876)', POSIX_ONLY, async (t) => {
  for (const count of ['x', '', '-1', '01', '1 ']) {
    const hive = await fakeHive(t, { status: 200, body: `${RUN_ID}\n${count}\n--settings\n/h/hooks.json` });
    const claude = await shimmed(t, hive.port);
    assert.deepEqual(await claude('go'), ['pty=T1', 'go'], JSON.stringify(count));
  }
});

test('a captured session\'s argv puts the workspace\'s language-server plugin right after the Hive\'s own --plugin-dir, as ptyCommand does, and nothing without one (#803, #924)', () => {
  const base = { ptyId: 'R1', cwd: '/wt', port: 4242, paths: HOST_PATHS, runDir: '/r', withHive: true, external: [], mcpPath: '/h/prompts/R1.mcp.json', hooksPath: '/h/hooks.json', pluginDir: '/h/plugin', extraArgs: ['--model', 'opus'], session: { id: 'S1', resume: false } };
  assert.deepEqual(runners.claude.launch({ ...base, lspPluginDir: '/h/lsp/hive', protocolPath: '/h/protocol/session.md' }).flat(), [
    '--mcp-config', '/h/prompts/R1.mcp.json', '--settings', '/h/hooks.json', '--plugin-dir', '/h/plugin', '--plugin-dir', '/h/lsp/hive',
    '--append-system-prompt-file', '/h/protocol/session.md', '--model', 'opus', '--session-id', 'S1',
  ]);
  assert.deepEqual(runners.claude.launch(base).flat(), ['--mcp-config', '/h/prompts/R1.mcp.json', '--settings', '/h/hooks.json', '--plugin-dir', '/h/plugin', '--model', 'opus', '--session-id', 'S1']);
});

test('-p, --version and a subcommand pass straight through, unregistered (#696, #347)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--session-id', 'S1']) });
  const claude = await shimmed(t, hive.port);
  for (const args of [['-p', 'hi'], ['--version'], ['mcp', 'list']]) {
    assert.deepEqual(await claude(...args), ['pty=T1', ...args], args.join(' '));
  }
  assert.deepEqual(hive.seen, []);
});

test('a refused register runs the user\'s command as typed, with no exit report (#696)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 409, body: '{"error":"no"}' });
  const claude = await shimmed(t, hive.port);
  assert.deepEqual(await claude('hello'), ['pty=T1', 'hello']);
  assert.deepEqual(hive.seen.map((s) => s.url), ['/hooks/terminals/T1/session']);
});

test('renderShim fills the command, the subcommands and the flags; installShim writes every agent\'s <home>/bin/<command> from the one template, executable (#696, #924, #932)', async (t) => {
  const agent: ShimAgent = { command: 'x', subcommands: ['a', 'b'], shimFlags: ['-q', '--q=*'] };
  assert.equal(renderShim('__HIVE_COMMAND__ "$__HIVE_COMMAND__" in __HIVE_SUBCOMMANDS__) __HIVE_FLAGS__) __HIVE_SH__', agent, 'C:\\t\\sh.exe'), 'x "$x" in a|b) -q|--q=*) C:\\t\\sh.exe');
  const home = await tempDir(t, 'home-');
  for (const id of AGENT_IDS) {
    const path = (await installShim(home, AGENTS[id], INSTALL)) ?? assert.fail('skipped');
    assert.equal(path, shimPath(home, AGENTS[id]));
    await assertMode(t, path, 0o755); // win32: no POSIX mode bits
    assert.doesNotMatch(await readFile(path, 'utf8'), /__HIVE_[A-Z]+__/, id);
  }
  assert.equal(shimPath('/h', { command: 'other' }), join('/h', 'bin', 'other'), 'one file per agent, named after its command');
});

test('on win32 installShim also writes <command>.cmd beside the POSIX shim, running it under the given sh.exe with MSYS\'s argument rewrite off; on darwin it writes none (#645)', async (t) => {
  const sh = 'C:\\Program Files\\Git\\bin\\sh.exe';
  const home = await tempDir(t, 'home-');
  for (const id of AGENT_IDS) {
    const path = (await installShim(home, AGENTS[id], { platform: 'win32', sh })) ?? assert.fail('skipped');
    assert.equal(path, shimPath(home, AGENTS[id]), 'the answer is still the POSIX shim');
    assert.equal(shimCmdPath(home, AGENTS[id]), `${path}.cmd`);
    const lines = (await readFile(shimCmdPath(home, AGENTS[id]), 'utf8')).split(/\r?\n/).filter((line) => line !== '' && !line.startsWith('rem '));
    assert.deepEqual(lines, ['@echo off', 'setlocal EnableExtensions DisableDelayedExpansion', 'set MSYS2_ARG_CONV_EXCL=*', `"${sh}" "%~dp0${AGENTS[id].command}" %*`], id);
  }
  const percent = await tempDir(t, 'home-');
  await installShim(percent, AGENTS.claude, { platform: 'win32', sh: 'C:\\100%\\%GIT%\\sh.exe' });
  assert.ok((await readFile(shimCmdPath(percent, AGENTS.claude), 'utf8')).includes('"C:\\100%%\\%%GIT%%\\sh.exe" "%~dp0claude" %*'), 'cmd.exe reads %% as one %');
  assert.equal(await readFile(shimPath(percent, AGENTS.claude), 'utf8'), await readFile(shimPath(home, AGENTS.claude), 'utf8'), 'the POSIX shim is untouched');
  const posix = await tempDir(t, 'home-');
  await installShim(posix, AGENTS.claude, INSTALL);
  await assert.rejects(access(shimCmdPath(posix, AGENTS.claude)), 'no .cmd off win32');
});

test('on the Windows lane the .cmd twin runs the shim under sh.exe: the real claude.exe behind the shim folder prints what it prints, and its exit code comes back through cmd.exe (#645)', ON_WINDOWS, async (t) => {
  const home = await tempDir(t, 'home-');
  const real = join(home, 'real');
  await mkdir(real);
  await copyFile(process.execPath, join(real, 'claude.exe')); // node.exe as the fake agent: -p and -e are its own flags
  await installShim(home, AGENTS.claude, { platform: 'win32', sh: posixShell().shell });
  // No HIVE_* names, so the shim passes straight through; one PATH key, since Windows' env names are case-insensitive
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH' && !name.startsWith('HIVE_')));
  const env = { ...base, PATH: [shimDir(home), real, envValue(process.env, 'PATH') ?? ''].join(';') };
  const runCmd = (args: string[]) => {
    const command = resolveExec(shimCmdPath(home, AGENTS.claude), args, { platform: 'win32', env });
    return run(command.file, [...command.args], { env: { ...env, ...command.env }, windowsVerbatimArguments: command.windowsVerbatimArguments });
  };
  assert.equal((await runCmd(['-p', '40+2'])).stdout.trim(), '42');
  await assert.rejects(runCmd(['-e', 'process.exit(3)']), { code: 3 });
});

test('every codex subcommand but resume, fork included, and every codex passthrough flag in any position reach the real codex as typed, unregistered (#932, #347)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['-c', 'x=1']) });
  const codex = await shimmed(t, hive.port, {}, AGENTS.codex);
  assert.ok(AGENTS.codex.subcommands.includes('fork') && !AGENTS.codex.subcommands.includes('resume'));
  const typed = [...AGENTS.codex.subcommands.map((word) => [word, 'x']), ...AGENTS.codex.shimFlags.map((flag) => ['a prompt', flag])];
  for (const args of typed) assert.deepEqual(await codex(...args), ['pty=T1', ...args], args.join(' '));
  assert.deepEqual(hive.seen, []);
});

test('a codex whose reply has no Hive MCP server (a local terminal) gets no MCP secret in its env (#932)', POSIX_ONLY, async (t) => {
  const hiveArgs = ['-c', 'projects={"/w"={trust_level="trusted"}}'];
  const hive = await fakeHive(t, { status: 200, body: answer(hiveArgs) });
  const codex = await shimmed(t, hive.port, {}, AGENTS.codex);
  assert.deepEqual(await codex(), [`pty=${RUN_ID}`, ...hiveArgs]);
});

test('a plain codex and codex "a prompt" register with agent=codex and the shim\'s folder, then run the real codex with the Hive\'s args first and the MCP secret in its env only (#932)', POSIX_ONLY, async (t) => {
  const hiveArgs = ['-c', 'projects={"/w"={trust_level="trusted"}}', '-c', 'mcp_servers.hive.url="http://127.0.0.1:1/mcp"', '--dangerously-bypass-hook-trust'];
  const hive = await fakeHive(t, { status: 200, body: answer(hiveArgs) });
  const work = await tempDir(t, 'work-');
  const codex = await shimmed(t, hive.port, { PWD: work }, AGENTS.codex);
  assert.deepEqual(await codex(), [`pty=${RUN_ID}`, `mcp=${SECRET}`, ...hiveArgs]);
  assert.deepEqual(await codex('a prompt'), [`pty=${RUN_ID}`, `mcp=${SECRET}`, ...hiveArgs, 'a prompt']);
  assert.deepEqual(hive.forms, [{ agent: 'codex', cwd: work }, { agent: 'codex', cwd: work }]);
  assert.deepEqual(hive.seen.map((s) => s.url), ['/hooks/terminals/T1/session', '/hooks/exit', '/hooks/terminals/T1/session', '/hooks/exit']);
});

test('the claude shim registers -c, -r and --resume in any position and a plain claude, each with its args posted, and gives none of them an MCP secret (#932, #347)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--settings', '/h/hooks.json']) });
  const work = await tempDir(t, 'work-');
  const claude = await shimmed(t, hive.port, { PWD: work });
  const typed = [['-c'], ['--resume', 'abc'], ['go', '-r'], []];
  for (const args of typed) assert.deepEqual(await claude(...args), [`pty=${RUN_ID}`, '--settings', '/h/hooks.json', ...args], args.join(' '));
  assert.deepEqual(hive.args, typed);
  assert.deepEqual(hive.forms, typed.map(() => ({ agent: 'claude', cwd: work })));
});

test('each of the user\'s args reaches the register whole, with an =, an @, spaces, quotes and a line break, and the real CLI as typed (#347)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--settings', '/h/hooks.json']) });
  const claude = await shimmed(t, hive.port);
  const typed = ['a b', 'k=v', '@notes.txt', "it's", 'two\nlines']; // curl reads no file for @: content after the first =
  const out = await claude(...typed);
  assert.deepEqual(hive.args, [typed]);
  assert.deepEqual(out, [`pty=${RUN_ID}`, '--settings', '/h/hooks.json', ...typed.flatMap((arg) => arg.split('\n'))]); // the fake prints one arg per line
});

test('resumeOf reads a new conversation or a resume, with the id only when the args name a uuid (#347)', () => {
  const id = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
  const NEW: ShimResume = { kind: 'new' };
  const cases: [AgentId, string[], ShimResume][] = [
    ['claude', [], NEW],
    ['claude', ['fix the bug'], NEW],
    ['claude', ['-r'], { kind: 'resume' }], // the picker
    ['claude', ['--resume'], { kind: 'resume' }],
    ['claude', ['-r', id], { kind: 'resume', sessionId: id }],
    ['claude', ['--resume', id, 'go on'], { kind: 'resume', sessionId: id }],
    ['claude', [`--resume=${id}`], { kind: 'resume', sessionId: id }],
    ['claude', ['-c'], { kind: 'resume' }],
    ['claude', ['go', '--continue'], { kind: 'resume' }],
    ['claude', ['--session-id', id], { kind: 'resume', sessionId: id }],
    ['claude', [`--session-id=${id}`], { kind: 'resume', sessionId: id }],
    ['claude', ['--resume', 'login bug'], { kind: 'resume' }], // a search term opens the picker: no id
    ['claude', ['-r', 'abc'], { kind: 'resume' }], // not a uuid: no id
    ['claude', ['-r', id, '--fork-session'], NEW], // a fork is a new conversation, under the Hive's id
    ['claude', ['-c', '--fork-session', '--session-id', id], { kind: 'resume', sessionId: id }], // the fork's id is the user's own
    ['claude', ['--session-id', id, '-r', '3f2504e0-4f89-11d3-9a0c-0305e82c3309', '--fork-session'], { kind: 'resume', sessionId: id }], // the fork runs its --session-id, whatever the order
    ['codex', [], NEW],
    ['codex', ['a prompt'], NEW],
    ['codex', ['resume'], { kind: 'resume' }],
    ['codex', ['resume', id], { kind: 'resume', sessionId: id }],
    ['codex', ['resume', '--last'], { kind: 'resume' }],
    ['codex', ['resume', 'abc'], { kind: 'resume' }],
    ['codex', ['fork', id], NEW],
    ['codex', ['a prompt', 'resume'], NEW], // a subcommand is the first word only, as the shim reads one
  ];
  for (const [agent, args, expected] of cases) assert.deepEqual(resumeOf(agent, args), expected, `${agent} ${args.join(' ')}`);
});

test('resumeOf reads copilot\'s --resume and --session-id with a uuid as that id, --continue and any other --resume as a resume with no id, the rest as new (#876)', () => {
  const id = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
  const other = '3f2504e0-4f89-11d3-9a0c-0305e82c3309';
  const NEW: ShimResume = { kind: 'new' };
  const cases: [string[], ShimResume][] = [
    [[], NEW],
    [['-i', 'a prompt'], NEW],
    [['--resume', id], { kind: 'resume', sessionId: id }],
    [[`--resume=${id}`], { kind: 'resume', sessionId: id }],
    [['--session-id', id], { kind: 'resume', sessionId: id }], // an existing id continues it, a new one starts under it (spike §3)
    [[`--session-id=${id}`], { kind: 'resume', sessionId: id }],
    [['--resume'], { kind: 'resume' }], // the picker
    [['--resume', 'abc1234'], { kind: 'resume' }], // a prefix the Hive does not resolve
    [['--resume', '--model', 'x'], { kind: 'resume' }], // never --model as the id
    [['--continue'], { kind: 'resume' }],
    [['--resume', id, '--session-id', other], { kind: 'resume', sessionId: other }], // the last uuid wins, as Claude's
  ];
  for (const [args, expected] of cases) assert.deepEqual(resumeOf('copilot', args), expected, args.join(' '));
});

test('a copilot whose stdin is a pipe (a headless prompt, spike §4) runs the real copilot as typed and posts no register (#876)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--session-id', 'S1']) });
  const copilot = await shimmed(t, hive.port, {}, AGENTS.copilot); // execFile: stdin is a pipe
  for (const args of [[], ['-i', 'a prompt']]) assert.deepEqual(await copilot(...args), ['pty=T1', ...args], args.join(' '));
  assert.deepEqual(hive.seen, []);
});

test('a copilot typed in a terminal registers, runs the real copilot with the Hive\'s args before the user\'s, then reports its exit (#876)', { skip: MSYS_TTY || NO_PTY }, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--session-id', 'S1'], ['COPILOT_AUTO_UPDATE=false']) });
  const copilot = await shimmed(t, hive.port, {}, AGENTS.copilot, true);
  assert.deepEqual(await copilot('-i', 'a prompt'), [`pty=${RUN_ID}`, '--session-id', 'S1', '-i', 'a prompt']);
  assert.deepEqual([hive.seen.map((s) => s.url), hive.args, hive.forms[0]?.agent], [['/hooks/terminals/T1/session', '/hooks/exit'], [['-i', 'a prompt']], 'copilot']);
});

test('in a terminal too, copilot --connect and every copilot passthrough flag and subcommand run as typed, unregistered (#876)', { skip: MSYS_TTY || NO_PTY }, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: answer(['--session-id', 'S1']) });
  const copilot = await shimmed(t, hive.port, {}, AGENTS.copilot, true);
  const typed = [['--connect', 'x'], ['--connect=x'], ...AGENTS.copilot.subcommands.map((word) => [word, 'x']), ...AGENTS.copilot.shimFlags.map((flag) => ['-i', 'a prompt', flag])];
  for (const args of typed) assert.deepEqual(await copilot(...args), ['pty=T1', ...args], args.join(' '));
  assert.deepEqual(hive.seen, []);
});

test('refusedReply answers the marker, then the message\'s first line only (#953)', () => {
  assert.equal(refusedReply('account claude missing: no token named work'), 'refused\naccount claude missing: no token named work');
  assert.equal(refusedReply('account github unreachable\nmore'), 'refused\naccount github unreachable');
});

test('a register refused for its account prints the reason and exits 1, running neither the real CLI nor an exit report (#953)', POSIX_ONLY, async (t) => {
  const hive = await fakeHive(t, { status: 200, body: refusedReply('account claude missing: no token named work') });
  const claude = await shimmed(t, hive.port);
  await assert.rejects(claude('hello'), (err: { code?: number; stderr?: string }) => err.code === 1 && /claude: account claude missing: no token named work/.test(err.stderr ?? ''));
  assert.deepEqual(hive.seen.map((s) => s.url), ['/hooks/terminals/T1/session']);
});

test('shimInstall is the platform with the shell found, or undefined with none; installShim then writes nothing, not even its folder (#1319)', async (t) => {
  assert.deepEqual(shimInstall('win32', { shell: 'C:\\Git\\bin\\sh.exe', gitRoot: 'C:\\Git' }), { platform: 'win32', sh: 'C:\\Git\\bin\\sh.exe' });
  assert.equal(shimInstall('win32', undefined), undefined);
  const home = await tempDir(t, 'home-');
  assert.equal(await installShim(home, AGENTS.claude, undefined), undefined);
  assert.equal(existsSync(shimDir(home)), false);
});
