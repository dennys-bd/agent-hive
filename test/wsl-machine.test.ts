import { after, type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MachineError, type RunSpec } from '../src/machine.js';
import { createPtyHost } from '../src/pty-host.js';
import { EDITOR_DEFAULTS } from '../src/types.js';
import { agentOnMachine } from '../src/wsl/distro-status.js';
import { grepArgs, type GrepLine, runGrep } from '../src/server-search.js';
import { wslVersionOf } from '../src/wsl/wsl-version.js';
import { helperHash, INSTALL_LINE, PROBE_LINE } from '../src/wsl/helper-install.js';
import { SPAWN_LINE } from '../src/wsl/helper-link.js';
import { createWslMachine, type WslMachine, type WslMachineDeps, wslFactory } from '../src/wsl/wsl-machine.js';
import { buildHelperBundle, DISTRO, fakeWslDeps, MUTE_HELPER, ownPath, standIns } from './fake-distro.js';
import { fakeMachine } from './fake-machine.js';
import { fakePtys } from './fakes.js';
import { hear } from './hear-child.js';
import { installRecord } from './memory-disk.js';
import { POSIX_DISTRO_HOME } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const BUNDLE = await buildHelperBundle({ after });
const TOKEN = 'fake-token-945';
const SECRET = '0'.repeat(64); // hive.secret's header takes 64 hex characters
const MUTE_TIMEOUT_MS = 3_000; // over the probe and the install on the slowest lane, so the wait that times out is the hello's
const GH_SCRIPT = 'process.stdout.write((process.env.GH_TOKEN ?? "unset") + "|" + (process.env.PATH === undefined ? "no path" : "path"))\n';
const PENDING_SCRIPT = 'process.stdin.on("end", () => process.exit(0)); process.stdin.resume();'; // ends with the helper, whose pipe it holds

interface Rig {
  deps: WslMachineDeps; home: string; folder: string; argv: string[][]; logs: string[];
  children: { args: readonly string[]; child: ChildProcess }[]; fakePty: ReturnType<typeof fakePtys>;
}

// The machine's deps over the fake wsl.exe, with every argv it ran and every child and log line it made
async function rigDeps(t: TestContext, over: Partial<WslMachineDeps> = {}, home?: string): Promise<Rig> {
  const distroHome = home ?? (await tempDir(t, 'wsl-distro-'));
  const pluginFolder = await tempDir(t, 'wsl-plugin-'); // never distroHome: the copy takes dot entries (#1330), the Hive's own .config folder there included
  const wsl = fakeWslDeps(distroHome);
  const argv: string[][] = [];
  const children: Rig['children'] = [];
  const logs: string[] = [];
  const fakePty = fakePtys();
  const deps: WslMachineDeps = {
    ...wsl,
    run: (file, args, opts) => { argv.push([file, ...args]); return wsl.run(file, args, opts); },
    spawn: (file, args, opts) => {
      argv.push([file, ...args]);
      const child = spawn(file, args, opts);
      children.push({ args, child });
      return child;
    },
    helperFile: BUNDLE, node: process.execPath, hivePort: () => 1, secret: SECRET, shimWords: () => [], language: () => 'en', claudePlanSidebar: () => false,
    editor: () => undefined, lspMuxFile: 'no-mux.mjs', // a run gets no language servers unless its test installs one (#1348)
    plugins: { dir: () => pluginFolder }, host: fakeMachine(), ptys: createPtyHost(fakePty.spawnPty), hostCwd: distroHome,
    lend: async () => ({ GH_TOKEN: TOKEN }), log: (line) => logs.push(line), ...over,
  };
  return { deps, home: distroHome, folder: join(distroHome, '.config', 'agent-hive', 'wsl'), argv, children, logs, fakePty };
}

async function rig(t: TestContext, over: Partial<WslMachineDeps> = {}, home?: string): Promise<Rig & { machine: WslMachine }> {
  const r = await rigDeps(t, over, home);
  const machine = createWslMachine(DISTRO, r.deps);
  t.after(() => machine.close());
  return { ...r, machine };
}

const refusedWith = (reason: string) => (err: unknown): boolean =>
  err instanceof MachineError && err.code === MachineError.UNAVAILABLE && err.reason === reason;
const spawnedWith = (r: Rig, line: string): ChildProcess[] => r.children.filter((c) => c.args.includes(line)).map((c) => c.child);
const probes = (r: Rig): number => r.argv.filter((a) => a.includes(PROBE_LINE)).length;
const helperFiles = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [])).filter((n) => n.startsWith('helper-'));
const exitOf = (child: ChildProcess | undefined): Promise<void> =>
  child === undefined || child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', () => resolve()));
const HANDLERS = { onExit: (): void => {}, onError: (): void => {} };
const terminal = (ptyId: string, cwd: string, more: Partial<RunSpec> = {}): RunSpec => ({ ptyId, slug: 'hive-945', workspace: 'w', cwd, terminal: true, ...more });

test('the first call probes, installs the helper once in place of any other, starts it and answers; a second call starts nothing (#945)', async (t) => {
  const first = await rigDeps(t);
  await mkdir(first.folder, { recursive: true });
  await writeFile(join(first.folder, 'helper-0000000000000000.mjs'), 'an older helper');
  const machine = createWslMachine(DISTRO, first.deps);
  t.after(() => machine.close());
  assert.equal((await machine.fs.stat(first.home)).isDirectory(), true);
  assert.deepEqual(await helperFiles(first.folder), [`helper-${helperHash(await readFile(BUNDLE))}.mjs`]);
  await machine.fs.stat(first.home);
  assert.deepEqual([spawnedWith(first, INSTALL_LINE).length, spawnedWith(first, SPAWN_LINE).length, probes(first)], [1, 1, 1]);
  const second = await rig(t, {}, first.home);
  await second.machine.fs.stat(second.home);
  assert.deepEqual([spawnedWith(second, INSTALL_LINE).length, spawnedWith(second, SPAWN_LINE).length], [0, 1], 'the hash is there: nothing copied');
});

test('a distro with no node rejects with node_missing, one with node 20 with node_old; neither copies the helper, and the next call probes again (#945)', async (t) => {
  const missing = await rig(t, { node: 'no-such-node-945' });
  await assert.rejects(missing.machine.fs.stat(missing.home), refusedWith('node_missing'));
  await assert.rejects(missing.machine.exec('ls', []), refusedWith('node_missing'));
  assert.equal(probes(missing), 2, 'a failed start leaves nothing behind');
  const old = join(await tempDir(t, 'wsl-node-'), 'node');
  await writeFile(old, '#!/bin/sh\necho own.version=20.11.0\n');
  await chmod(old, 0o755);
  const aged = await rig(t, { node: old });
  await assert.rejects(aged.machine.fs.stat(aged.home), refusedWith('node_old'));
  for (const r of [missing, aged]) assert.deepEqual([spawnedWith(r, INSTALL_LINE).length, await helperFiles(r.folder)], [0, []]);
});

test('a watch on a machine whose start fails reports the reason through onError, once, and no event (#945)', async (t) => {
  const r = await rig(t, { node: 'no-such-node-945' });
  const errors = await new Promise<unknown[]>((resolve) => {
    const seen: unknown[] = [];
    r.machine.watch(r.home, { recursive: false }, () => assert.fail('no event'), (err) => { seen.push(err); resolve(seen); });
  });
  assert.equal(errors.length, 1);
  assert.ok(refusedWith('node_missing')(errors[0]));
});

test('the helper ending rejects a pending call with machine_unavailable; the next call starts it again on the same relay port (#945)', async (t) => {
  const r = await rig(t);
  await r.machine.fs.stat(r.home);
  const port = await readFile(join(r.folder, 'relay-port'), 'utf8');
  const hooks = await readFile(join(r.folder, 'hooks.json'), 'utf8');
  const pending = r.machine.exec(process.execPath, ['-e', PENDING_SCRIPT]);
  await new Promise((resolve) => setImmediate(resolve)); // the request is on the wire
  spawnedWith(r, SPAWN_LINE)[0]?.kill();
  await assert.rejects(pending, (err: unknown) => err instanceof MachineError && err.code === MachineError.UNAVAILABLE);
  await r.machine.fs.stat(r.home);
  assert.equal(spawnedWith(r, SPAWN_LINE).length, 2);
  assert.equal(await readFile(join(r.folder, 'relay-port'), 'utf8'), port);
  assert.equal(await readFile(join(r.folder, 'hooks.json'), 'utf8'), hooks, 'hooks.json still names the same relay port');
});

test('an exec through the machine sees the lent GH_TOKEN and its PATH, a caller\'s own GH_TOKEN wins, and the token is in no argv and no log line (#945)', async (t) => {
  const r = await rig(t);
  const gh = join(r.home, 'gh.js');
  await writeFile(gh, GH_SCRIPT);
  assert.equal((await r.machine.exec(process.execPath, [gh])).stdout, `${TOKEN}|path`);
  assert.equal((await r.machine.exec(process.execPath, [gh], { env: { GH_TOKEN: 'caller-945' } })).stdout, 'caller-945|path');
  assert.ok(!r.argv.flat().some((arg) => arg.includes(TOKEN)), 'no argv wsl.exe got');
  assert.ok(!r.logs.some((line) => line.includes(TOKEN)), 'no log line');
});

test('a lend that answers {} puts no GH_TOKEN in an exec, a run or a pty, and logs nothing (#1329)', async (t) => {
  const r = await rig(t, { lend: async () => ({}) });
  const gh = join(r.home, 'gh.js');
  await writeFile(gh, GH_SCRIPT);
  assert.equal((await r.machine.exec(process.execPath, [gh])).stdout, 'unset|path');
  const ran = await r.machine.run({ command: process.execPath, args: [gh], cwd: r.home, env: {} });
  assert.equal(ran.stdout.toString(), 'unset|path');
  await r.machine.pty.spawn(terminal('P1329', r.home), HANDLERS).started;
  assert.equal(r.fakePty.ptys[0]?.options.env.GH_TOKEN, undefined);
  assert.ok(!r.logs.some((line) => line.includes('GitHub')), r.logs.join('\n'));
  for (const pty of r.fakePty.ptys) pty.exit(0);
});

test('a run through the machine gets the lent GH_TOKEN (#1329)', async (t) => {
  const r = await rig(t);
  const gh = join(r.home, 'gh.js');
  await writeFile(gh, GH_SCRIPT);
  const ran = await r.machine.run({ command: process.execPath, args: [gh], cwd: r.home, env: {} });
  assert.equal(ran.stdout.toString(), `${TOKEN}|path`);
});

test('a lend that rejects lets the call through without GH_TOKEN, and the log says the chosen account has none, never a value (#945, #1329)', async (t) => {
  const r = await rig(t, { lend: async () => { throw new Error(`no token, not even ${TOKEN}`); } });
  const gh = join(r.home, 'gh.js');
  await writeFile(gh, GH_SCRIPT);
  assert.equal((await r.machine.exec(process.execPath, [gh])).stdout, 'unset|path');
  assert.ok(r.logs.includes(`wsl ${DISTRO}: the chosen GitHub account has no token to lend`), r.logs.join('\n'));
  assert.ok(!r.logs.some((line) => line.includes(TOKEN)));
});

const ECHO = 'process.stdin.pipe(process.stdout)';
const UP = 'console.log("up"); setInterval(() => undefined, 1000)';

test('process as the first call starts the helper, and what was written before its hello is echoed (#1345)', async (t) => {
  const r = await rig(t);
  const child = r.machine.process(process.execPath, ['-e', ECHO], { cwd: r.home, env: {} });
  const heard = hear(child);
  child.stdin.end('before the hello');
  await heard.closed;
  assert.equal(heard.stdout().toString(), 'before the hello');
  assert.deepEqual([heard.events, probes(r)], [[['exit', 0, null], ['close', 0, null]], 1]);
});

test('a process on a machine whose start fails, or that is closed, is one error with the reason, then close (#1345)', async (t) => {
  const r = await rig(t, { node: 'no-such-node-945' });
  const failed = hear(r.machine.process('x', [], { cwd: r.home, env: {} }));
  await failed.closed;
  assert.deepEqual(failed.events, [['error', 'machine_unavailable', 'node_missing'], ['close', null, null]]);
  r.machine.close();
  const late = hear(r.machine.process('x', [], { cwd: r.home, env: {} }));
  await late.closed;
  assert.deepEqual(late.events, [['error', 'machine_unavailable', 'closed'], ['close', null, null]]);
});

test('the helper dying tells a running process\'s caller, and the next process starts the helper again (#1345)', async (t) => {
  const r = await rig(t);
  const heard = hear(r.machine.process(process.execPath, ['-e', UP], { cwd: r.home, env: {} }));
  await heard.line();
  spawnedWith(r, SPAWN_LINE)[0]?.kill();
  await heard.closed;
  assert.deepEqual(heard.events, [['error', 'machine_unavailable', 'link_closed'], ['close', null, null]]);
  const child = r.machine.process(process.execPath, ['-e', ECHO], { cwd: r.home, env: {} });
  const again = hear(child);
  child.stdin.end('again');
  await again.closed;
  assert.deepEqual([again.stdout().toString(), spawnedWith(r, SPAWN_LINE).length], ['again', 2]);
});

test('a process sees the lent GH_TOKEN and its PATH; a caller\'s own wins, the empty one too; the token is in no argv and no log line (#1345)', async (t) => {
  const r = await rig(t);
  const gh = join(r.home, 'gh.js');
  await writeFile(gh, GH_SCRIPT);
  const seen = async (env: NodeJS.ProcessEnv): Promise<string> => {
    const heard = hear(r.machine.process(process.execPath, [gh], { cwd: r.home, env }));
    await heard.closed;
    return heard.stdout().toString();
  };
  assert.deepEqual([await seen({}), await seen({ GH_TOKEN: 'caller-945' }), await seen({ GH_TOKEN: '' })], [`${TOKEN}|path`, 'caller-945|path', '|path']);
  assert.ok(!r.argv.flat().some((arg) => arg.includes(TOKEN)), 'no argv wsl.exe got');
  assert.ok(!r.logs.some((line) => line.includes(TOKEN)), 'no log line');
});

test('the search\'s git grep runs through the machine and answers its match (#1345)', async (t) => {
  const r = await rig(t);
  const repo = join(r.home, 'repo');
  await mkdir(repo);
  await writeFile(join(repo, 'a.txt'), 'one\nthe port\n');
  await r.machine.exec('git', ['init', '-q'], { cwd: repo });
  const lines: GrepLine[] = [];
  const args = grepArgs(repo, { q: 'port', isCaseSensitive: true, isWholeWord: false, isRegex: false });
  const outcome = await runGrep(r.machine, repo, args, (line) => { lines.push(line); return true; }, new AbortController().signal);
  assert.deepEqual([outcome, lines.map(({ file, line }) => [file, line])], [{ kind: 'done' }, [['a.txt', 2]]]);
});

test('close() ends the helper, and a call after it rejects with closed and spawns nothing (#945)', async (t) => {
  const r = await rig(t);
  await r.machine.fs.stat(r.home);
  const helper = spawnedWith(r, SPAWN_LINE)[0];
  r.machine.close();
  await exitOf(helper);
  const spawned = r.children.length;
  await assert.rejects(r.machine.fs.stat(r.home), refusedWith('closed'));
  assert.deepEqual([r.children.length, probes(r)], [spawned, 1]);
});

test('info() after close() throws closed, both before the first hello and after one (#945)', async (t) => {
  const fresh = await rig(t);
  fresh.machine.close();
  assert.throws(() => fresh.machine.info(), refusedWith('closed'));
  assert.equal(fresh.children.length, 0, 'nothing started');
  const r = await rig(t);
  await r.machine.fs.stat(r.home);
  r.machine.close();
  assert.throws(() => r.machine.info(), refusedWith('closed'));
});

test('close() between the first call and its hello rejects the call with closed, and the helper\'s child is gone (#945)', async (t) => {
  const mute = join(await tempDir(t, 'wsl-mute-'), 'mute.mjs');
  await writeFile(mute, MUTE_HELPER);
  const r = await rig(t, { helperFile: mute, helloTimeoutMs: MUTE_TIMEOUT_MS * 10 });
  const call = r.machine.fs.stat(r.home);
  while (spawnedWith(r, SPAWN_LINE).length === 0) await new Promise((resolve) => setTimeout(resolve, 10)); // the start is in the hello's wait
  r.machine.close();
  await assert.rejects(call, refusedWith('closed'));
  const [helper] = spawnedWith(r, SPAWN_LINE);
  await exitOf(helper);
  assert.ok(helper && (helper.exitCode !== null || helper.signalCode !== null), 'the helper\'s wsl.exe ended');
});

test('close() after the hello but before the start is adopted rejects the call with closed, and the helper\'s child is gone (#945)', async (t) => {
  let machine: WslMachine | undefined;
  // shimWords is read while the Hive's folder is prepared, after the hello and before adopt
  const r = await rigDeps(t, { shimWords: () => { machine?.close(); return []; } });
  machine = createWslMachine(DISTRO, r.deps);
  t.after(() => machine?.close());
  await assert.rejects(machine.fs.stat(r.home), refusedWith('closed'));
  const [helper] = spawnedWith(r, SPAWN_LINE);
  await exitOf(helper);
  assert.ok(helper && (helper.exitCode !== null || helper.signalCode !== null), 'the helper\'s wsl.exe ended');
});

test('info() before the first hello throws starting and starts the helper; after it, the helper\'s facts (#945)', async (t) => {
  const r = await rig(t);
  assert.throws(() => r.machine.info(), refusedWith('starting'));
  await r.machine.fs.stat(r.home);
  assert.equal(r.machine.info().platform, process.platform);
  assert.equal(spawnedWith(r, SPAWN_LINE).length, 1, 'info\'s start and the stat shared one');
});

test('wslVersion() is null before the first hello and the hello\'s after it, and starts nothing on its own (#946)', async (t) => {
  const r = await rig(t);
  assert.equal(r.machine.wslVersion(), null);
  assert.equal(spawnedWith(r, SPAWN_LINE).length, 0, 'no helper started for it');
  await r.machine.fs.stat(r.home);
  // the fake distro is the host: its own osrelease decides what the helper said
  assert.equal(r.machine.wslVersion(), wslVersionOf(() => readFileSync('/proc/sys/kernel/osrelease', 'utf8')));
});

test('a helper that never says hello fails the start with helper_failed once the timeout passes, and its child is killed (#945)', async (t) => {
  const mute = join(await tempDir(t, 'wsl-mute-'), 'mute.mjs');
  await writeFile(mute, MUTE_HELPER);
  const r = await rig(t, { helperFile: mute, helloTimeoutMs: MUTE_TIMEOUT_MS });
  await assert.rejects(r.machine.fs.stat(r.home), refusedWith('helper_failed'));
  const [helper] = spawnedWith(r, SPAWN_LINE);
  assert.ok(helper, 'the start reached the hello\'s wait');
  await exitOf(helper);
  assert.equal(helper.killed, true);
});

test('a pty through the machine starts once the helper has, with GH_TOKEN in its lent env and in no argv; a caller\'s own lent value wins (#945)', async (t) => {
  const r = await rig(t);
  await r.machine.pty.spawn(terminal('P945', r.home), HANDLERS).started;
  await r.machine.pty.spawn(terminal('P946', r.home, { lent: { GH_TOKEN: 'caller-945' } }), HANDLERS).started;
  const [lent, own] = r.fakePty.ptys;
  assert.ok(lent && own);
  assert.equal(lent.options.env.GH_TOKEN, TOKEN);
  assert.ok(String(lent.options.env.WSLENV).split(':').includes('GH_TOKEN'));
  assert.equal(own.options.env.GH_TOKEN, 'caller-945');
  assert.ok(![lent, own].some((p) => [p.file, ...p.args].some((arg) => arg.includes(TOKEN))));
  assert.equal(r.machine.pty.pid('P945'), undefined);
  for (const pty of r.fakePty.ptys) pty.exit(0);
});

test('a plan sidebar switch changed after the helper started reaches the next agent run; a terminal does not sync it (#1261)', async (t) => {
  let planSidebar = false;
  const r = await rig(t, { claudePlanSidebar: () => planSidebar });
  const isOff = async (): Promise<boolean> => 'enabledPlugins' in JSON.parse(await readFile(join(r.folder, 'hooks.json'), 'utf8'));
  await r.machine.fs.stat(r.home);
  assert.equal(await isOff(), true);
  planSidebar = true;
  await r.machine.pty.spawn(terminal('P1261', r.home), HANDLERS).started;
  assert.equal(await isOff(), true, 'a terminal runs no agent');
  const run = { withHive: true, external: [], extraArgs: [], session: { id: 'S1261', resume: false } };
  await r.machine.pty.spawn({ ptyId: 'P1262', slug: 'hive-1261', workspace: 'w', cwd: r.home, agent: { id: 'claude', run } }, HANDLERS).started;
  assert.equal(await isOff(), false);
  assert.equal(spawnedWith(r, SPAWN_LINE).length, 1, 'the helper never restarted');
  for (const pty of r.fakePty.ptys) pty.exit(0);
});

test('a pty on a machine whose start fails rejects started with the reason, and its kill resolves (#945)', async (t) => {
  const r = await rig(t, { node: 'no-such-node-945' });
  const handle = r.machine.pty.spawn(terminal('P947', r.home), HANDLERS);
  await assert.rejects(handle.started, refusedWith('node_missing'));
  await handle.kill();
  assert.equal(r.fakePty.ptys.length, 0);
});

test('wslFactory hands no factory off win32, and on win32 a machine per distro that starts nothing until a call (#945)', async (t) => {
  const r = await rigDeps(t);
  assert.equal(wslFactory('darwin', r.deps), undefined);
  assert.equal(wslFactory('linux', r.deps), undefined);
  const machine = wslFactory('win32', r.deps)?.('Ubuntu-24.04');
  t.after(() => machine?.close());
  assert.equal(machine?.id, 'wsl:Ubuntu-24.04');
  assert.deepEqual([r.argv.length, r.children.length], [0, 0]);
});

const hasClaude = (machine: WslMachine): boolean | undefined => machine.info().agents.find((a) => a.agent === 'claude')?.available;
const PATH_SCRIPT = 'process.stdout.write(process.env.PATH ?? "")';

test('readTools answers with no helper and starts none; a closed machine answers nothing (#1324)', async (t) => {
  const r = await rig(t, { node: 'no-such-node-1324' });
  await ownPath(r.home);
  await standIns(r.home, { git: 'git version 2.43.0', node: 'v20.19.0' });
  const read = await r.machine.readTools();
  assert.deepEqual(read?.tools.find((tool) => tool.tool === 'node'), { tool: 'node', available: true, version: 'v20.19.0' });
  assert.deepEqual([probes(r), r.children.length], [0, 0]);
  r.machine.close();
  assert.equal(await r.machine.readTools(), undefined);
});

test('an agent installed after the hello is the machine\'s from the next read on, and a new hello replaces the read (#1324)', async (t) => {
  const r = await rig(t);
  await ownPath(r.home);
  await r.machine.fs.stat(r.home);
  assert.equal(hasClaude(r.machine), false);
  await standIns(r.home, { claude: '2.1.334' });
  assert.equal(hasClaude(r.machine), false, 'the hello\'s list is as old as the helper');
  await r.machine.readTools();
  assert.equal(hasClaude(r.machine), true);
  assert.equal(await agentOnMachine('claude', r.machine, { language: 'en', skipClaudeLogin: true, skipCopilotLogin: true }), undefined, 'a start is let through');
  await rm(join(r.home, 'bin', 'claude'));
  const [helper] = spawnedWith(r, SPAWN_LINE);
  helper?.kill();
  await exitOf(helper);
  await r.machine.fs.stat(r.home).catch(() => undefined); // the call may meet the ending link; the next one starts the helper again
  await r.machine.fs.stat(r.home);
  assert.equal(hasClaude(r.machine), false);
});

test('after a read, a call that names no PATH carries the read\'s, and a caller\'s own wins (#1324)', async (t) => {
  const r = await rig(t);
  await ownPath(r.home);
  await r.machine.fs.stat(r.home);
  const read = await r.machine.readTools();
  assert.ok(read);
  const seen = async (env?: NodeJS.ProcessEnv): Promise<string> => (await r.machine.exec(process.execPath, ['-e', PATH_SCRIPT], env && { env })).stdout;
  assert.deepEqual([await seen(), await seen({ PATH: '/caller' })], [read.path, '/caller']);
  const ran = await r.machine.run({ command: process.execPath, args: ['-e', PATH_SCRIPT], cwd: r.home, env: {} });
  assert.equal(ran.stdout.toString(), read.path);
  const heard = hear(r.machine.process(process.execPath, ['-e', PATH_SCRIPT], { cwd: r.home, env: {} }));
  await heard.closed;
  assert.equal(heard.stdout().toString(), read.path);
});

test('a read that fails leaves the machine\'s facts as they were and logs one line, with nothing the distro printed (#1324)', async (t) => {
  let isBroken = false;
  const base = await rigDeps(t);
  const machine = createWslMachine(DISTRO, {
    ...base.deps,
    run: (file, args, opts) => (isBroken ? Promise.reject(Object.assign(new Error('x'), { code: 1, stdout: Buffer.from('printed') })) : base.deps.run(file, args, opts)),
  });
  t.after(() => machine.close());
  await machine.fs.stat(base.home);
  const before = machine.info();
  isBroken = true;
  assert.equal(await machine.readTools(), undefined);
  assert.deepEqual(machine.info(), before);
  const hives = base.logs.filter((line) => !line.includes('wsl-helper:')); // the helper's own start lines are not the read's
  assert.deepEqual(hives, [`wsl ${DISTRO}: its tools could not be read`]);
});

test('a claude run loads the servers installed in the distro, and the packaged mux is copied there for their checkers (#1348)', { skip: POSIX_DISTRO_HOME }, async (t) => {
  const lspMuxFile = join(await tempDir(t, 'wsl-mux-'), 'mux.mjs');
  await writeFile(lspMuxFile, 'the mux');
  const r = await rig(t, { editor: () => EDITOR_DEFAULTS, lspMuxFile });
  const [record, text] = installRecord(r.folder, 'pyright');
  await mkdir(dirname(record), { recursive: true });
  await writeFile(record, text);
  const run = { withHive: true, external: [], extraArgs: [], session: { id: 'S1348', resume: false } };
  await r.machine.pty.spawn({ ptyId: 'P1348', slug: 'hive-1348', workspace: 'w', cwd: r.home, env: { PATH: dirname(process.execPath) }, agent: { id: 'claude', run } }, HANDLERS).started;
  const dir = join(r.folder, 'runs', 'P1348', 'lsp');
  const entries = JSON.parse(await readFile(join(dir, '.lsp.json'), 'utf8')) as Record<string, { args: string[] }>;
  const mux = join(r.folder, 'lsp-mux.mjs');
  assert.deepEqual(entries['pyright-langserver']?.args, [mux, join(dir, 'mux-pyright-langserver.json')]);
  assert.equal(await readFile(mux, 'utf8'), 'the mux');
  assert.ok((await readFile(join(r.folder, 'runs', 'P1348', 'run.sh'), 'utf8')).includes(`--plugin-dir '${dir}'`));
  for (const pty of r.fakePty.ptys) pty.exit(0);
});
