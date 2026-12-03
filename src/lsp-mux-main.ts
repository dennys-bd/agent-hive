// The process Claude Code starts for a worker's .lsp.json entry that has checkers (F5F62API-1): argv is the manifest, the cwd is the worker's
// worktree. It spawns the language server and the checkers with argv arrays, never a shell, and drives the pure core in lsp-mux.ts over
// their stdio and its own. Its node:child_process and node:fs imports carry a biome-ignore: the process is the Hive's own, not a task's.
// biome-ignore lint/style/noRestrictedImports: the mux is a process of the Hive's own on the worker's machine; it spawns the servers itself (#158)
import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
// biome-ignore lint/style/noRestrictedImports: reads its own manifest from the host's disk (#158)
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { resolveExec } from './exec-path.js';
import { findCandidate } from './formatter-detect.js';
import { HOST } from './host-fs.js';
import { killTree, treeSpawnOptions } from './kill-tree.js';
import { configurationOf } from './lsp-answers.js';
import { createDecoder, frame } from './lsp-framing.js';
import { createMux, type Mux } from './lsp-mux.js';
import { type MuxChecker, type MuxLaunch, type MuxManifest, parseManifest } from './lsp-mux-manifest.js';
import { withoutHiveEnv } from './spawn.js';

const BAD_MANIFEST = 2;
const NO_PRIMARY = 1; // the primary could not start, or ended without a code
interface Planned { name: string; launch: MuxLaunch; configuration?: unknown } // name '' is the primary: its stderr is the entry's own, unprefixed
// Never a command line or args: a checker's extra args may hold a token
const say = (line: string): void => { process.stderr.write(`hive lsp mux: ${line}\n`); };

async function readManifest(path: string | undefined): Promise<MuxManifest | { failure: string }> {
  if (path === undefined) return { failure: 'no manifest given' };
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return { failure: 'the manifest cannot be read' };
  }
  return parseManifest(text);
}

// The worktree's own copy wins, as in the editor (lsp-host.ts); else the Hive's install
async function checkerLaunch(checker: MuxChecker, root: string): Promise<MuxLaunch | undefined> {
  const own = checker.project === undefined ? undefined : await findCandidate(HOST, checker.project.candidates, root, '');
  return own !== undefined && checker.project !== undefined ? { command: own, args: checker.project.args } : checker.hive;
}

// A linter that is absent must never cost the worker its language server: one line, and the mux runs without it
async function secondariesOf(checkers: readonly MuxChecker[], root: string): Promise<Planned[]> {
  const found = await Promise.all(checkers.map(async (checker) => ({ checker, launch: await checkerLaunch(checker, root) })));
  return found.flatMap(({ checker, launch }) => {
    if (launch !== undefined) return [{ name: checker.id, launch, configuration: configurationOf(checker.id, root) }];
    say(`${checker.id} skipped: no copy in the project and no install of the Hive's`);
    return [];
  });
}

// One child, its stdout decoded, its stderr forwarded line by line; onClose runs once, after an error or a close
function startChild(planned: Planned, env: NodeJS.ProcessEnv, onMessage: (m: unknown) => void, onClose: (code: number | null) => void): ChildProcess | undefined {
  const label = planned.name === '' ? 'the language server' : planned.name;
  let child: ChildProcessWithoutNullStreams;
  try {
    const run = resolveExec(planned.launch.command, planned.launch.args, { platform: process.platform, env });
    child = spawn(run.file, [...run.args], { cwd: process.cwd(), env: { ...env, ...run.env }, stdio: 'pipe',
      windowsVerbatimArguments: run.windowsVerbatimArguments, ...treeSpawnOptions(process.platform) });
  } catch {
    // a synchronous throw must not unwind past the children already started: they are detached and would outlive the mux
    say(`${label} could not start`); // never the command: its args may hold a token
    return undefined;
  }
  let isClosed = false;
  const close = (code: number | null): void => {
    if (isClosed) return;
    isClosed = true;
    onClose(code);
  };
  child.stdout.on('data', createDecoder(onMessage, (reason) => say(`${label}: ${reason}`), (reason) => {
    say(`${label}: ${reason}`);
    void killTree(child.pid, process.platform);
  }));
  createInterface({ input: child.stderr }).on('line', (line) => { process.stderr.write(planned.name === '' ? `${line}\n` : `${planned.name}: ${line}\n`); });
  child.stdin.on('error', () => undefined); // EPIPE once it died: its close tells
  child.on('error', () => {
    if (child.pid !== undefined) return; // a running child's error (a failed kill, say) is not a failure to start: its close tells when it is gone
    say(`${label} could not start`);
    close(null);
  });
  child.on('close', (code) => close(code));
  return child;
}

let children: readonly (ChildProcess | undefined)[] = []; // module-level so a crash of main can still end them
const killAll = (): Promise<unknown> => Promise.all(children.map((c) => killTree(c?.pid, process.platform)));

// The Hive's own env a server must not inherit (withoutHiveEnv, as the editor's host does), and what only the pty of a run sets
const RUN_ONLY_ENV = ['ELECTRON_RUN_AS_NODE', 'HIVE_SECRET_FILE', 'HIVE_PORT', 'HIVE_PTY_ID']; // ELECTRON_RUN_AS_NODE: how the Hive runs this script
const childEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(withoutHiveEnv(process.env)).filter(([name]) => !RUN_ONLY_ENV.includes(name)));

async function main(): Promise<void> {
  const manifest = await readManifest(process.argv[2]);
  if ('failure' in manifest) {
    say(manifest.failure);
    process.exitCode = BAD_MANIFEST;
    return;
  }
  const root = process.cwd();
  const secondaries = await secondariesOf(manifest.checkers, root);
  let primaryCode: number | null = null;
  let isStopping = false;
  // stdout flushed first: an exit right after a write would lose the last frame on a pipe that is asynchronous
  const stop = (code: number): void => {
    if (isStopping) return;
    isStopping = true;
    void killAll().finally(() => process.stdout.write('', () => process.exit(code)));
  };
  // The children are detached, so nothing but this process ends them: every way the mux can die goes through stop
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => stop(0));
  process.stdout.on('error', () => stop(0)); // the client's pipe is gone
  process.stdin.on('error', () => stop(0));
  const mux: Mux = createMux({
    root, secondaries: secondaries.map(({ name, configuration }) => ({ id: name, configuration })),
    send: (i, m) => {
      const stdin = children[i]?.stdin;
      if (stdin?.writable) stdin.write(frame({ jsonrpc: '2.0', ...m }));
    },
    toClient: (m) => { process.stdout.write(frame({ jsonrpc: '2.0', ...m })); },
    log: say, end: () => stop(primaryCode ?? NO_PRIMARY),
    kill: (i) => { void killTree(children[i]?.pid, process.platform); },
  });
  children = [{ name: '', launch: manifest.primary }, ...secondaries].map((planned, i) =>
    startChild(planned, childEnv(), (m) => mux.fromProcess(i, m), (code) => {
      if (i === 0) primaryCode = code;
      mux.gone(i);
    }));
  children.forEach((c, i) => { if (c === undefined) mux.gone(i); });
  process.stdin.on('data', createDecoder((m) => mux.fromClient(m), say));
  process.stdin.on('end', () => stop(0)); // Claude Code is gone: nothing may outlive it
}

main().catch(() => {
  say('failed unexpectedly');
  void killAll().finally(() => process.exit(NO_PRIMARY));
});
