// The Windows installs (#1337): winget found on PATH and run for one tool at a time. A job's end is published only after the Hive looked at the
// machine again, so a screen that reads GET /machines on the event sees what is there. The state lives in this process, never on the disk.
import { type ChildProcess, spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import type { DetectedLists } from './detected.js';
import { findExec } from './exec-path.js';
import { killTree, treeSpawnOptions } from './kill-tree.js';
import { type Logger, UNSAFE_CHARS } from './log.js';
import type { MachineInstallState, WingetTool } from './types.js';
import { wingetArgs } from './winget.js';

const DRAIN_MS = 1_000; // an installer left running may hold winget's output open: its close would never come
const LINES_KEPT = 20;
const LINE_MAX = 500;
const REST_MAX = 64 * 1024; // of a line still arriving
const NOT_STARTED = 'winget could not be started'; // never the error's own words: they hold the path

export type LinkStat = (file: string) => { isDirectory(): boolean };

/** winget by its full path, from PATH's absolute folders. winget.exe is an app execution alias, which stat may refuse to follow, so any entry
 *  that is no folder counts. Only here: with this rule the Store's python stub would read as installed. .EXE alone, as findGitExe. */
export function findWinget(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, stat: LinkStat = lstatSync): readonly string[] | undefined {
  if (platform !== 'win32') return undefined;
  const isFile = (file: string): boolean => {
    try {
      return !stat(file).isDirectory();
    } catch {
      return false; // not there
    }
  };
  const file = findExec('winget', { platform, env: { ...env, PATHEXT: '.EXE' }, isFile });
  return file === undefined ? undefined : [file];
}

/** Whether the Hive sees `tool` after a detection. git is Git for Windows, so it is its shell that counts. */
export const isFound = (tool: WingetTool, { agents, tools }: DetectedLists, hasShell: boolean): boolean =>
  (tool === 'git' ? hasShell : agents.some((a) => a.agent === tool && a.available) || tools.some((x) => x.tool === tool && x.available));

// A spinner's frame, or a line with a bar
const PROGRESS = /^[-\\|/\s]+$|[█▒]/;
type Stream = 'stdout' | 'stderr';
export interface OutputTail { push(stream: Stream, chunk: string): void; lines(): string[] }

/** The last lines winget printed, as a person would read them: winget redraws its progress with \r, so that ends a line too. */
export function outputTail(): OutputTail {
  let kept: string[] = [];
  let rest: Record<Stream, string> = { stdout: '', stderr: '' };
  const keep = (raw: string): void => {
    const line = stripVTControlCharacters(raw).replace(UNSAFE_CHARS, ' ').trim().slice(0, LINE_MAX);
    if (line !== '' && !PROGRESS.test(line)) kept = [...kept, line].slice(-LINES_KEPT);
  };
  return {
    push: (stream, chunk) => {
      const parts = (rest[stream] + chunk).split(/[\r\n]/);
      rest = { ...rest, [stream]: (parts.pop() ?? '').slice(-REST_MAX) };
      parts.forEach(keep);
    },
    lines: () => {
      keep(rest.stdout);
      keep(rest.stderr);
      rest = { stdout: '', stderr: '' };
      return kept;
    },
  };
}

export interface Ended { exitCode: number | null; lines: string[] }

// winget's codes for a package that is there already: no applicable update, already installed, another version installed
const ALREADY_INSTALLED: ReadonlySet<number> = new Set([0x8a15002b, 0x8a150061, 0x8a15010d]);

export function endState(isCancelled: boolean, { exitCode, lines }: Ended, found: boolean): MachineInstallState {
  if (isCancelled) return { state: 'cancelled' };
  if (exitCode === 0 || (exitCode !== null && ALREADY_INSTALLED.has(exitCode))) return { state: 'done', found };
  return { state: 'failed', exitCode, lines };
}

export interface WingetJobDeps {
  find(): readonly string[] | undefined; // findWinget's; a test's is node and a script, which the argv follows
  platform: NodeJS.Platform; // the process tree's
  env(): NodeJS.ProcessEnv;
  cwd: string; // the home: the daemon's own may be a repository, whose files an installer could load by name
  settle(tool: WingetTool): Promise<boolean>; // once winget ended, whatever its end: the machine is looked at again. Answers isFound
  onState(tool: WingetTool, state: MachineInstallState): void;
  log: Pick<Logger, 'info' | 'error'>;
}
export interface WingetJobs {
  isAvailable(): boolean;
  start(tool: WingetTool): 'started' | 'no_winget' | 'install_running';
  cancel(tool: WingetTool): void; // no such job running, or winget gone already: no change
  running(): WingetTool | undefined;
  stateOf(tool: WingetTool): MachineInstallState | undefined;
  close(): void; // the server's: a running winget is killed and nothing more is published
}

// One job's process state, mutated as its process moves
interface Job { readonly tool: WingetTool; child?: ChildProcess; isCancelled: boolean; hasEnded: boolean }

// Starts winget before it returns, so the caller's request and the start are one step
function runWinget(job: Job, command: readonly string[], deps: WingetJobDeps): Promise<Ended> {
  const [file = '', ...before] = command;
  const output = outputTail();
  return new Promise((resolve) => {
    const failStart = (): void => {
      job.hasEnded = true;
      resolve({ exitCode: null, lines: [NOT_STARTED] });
    };
    let child: ChildProcess;
    try {
      child = spawn(file, [...before, ...wingetArgs(job.tool)], { cwd: deps.cwd, env: deps.env(), stdio: ['ignore', 'pipe', 'pipe'], ...treeSpawnOptions(deps.platform) });
    } catch {
      failStart();
      return;
    }
    job.child = child;
    for (const name of ['stdout', 'stderr'] as const) {
      child[name]?.setEncoding('utf8');
      child[name]?.on('data', (chunk: string) => output.push(name, chunk));
    }
    let drain: NodeJS.Timeout | undefined;
    const end = (code: number | null): void => {
      clearTimeout(drain);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ exitCode: code === null ? null : code >>> 0, lines: output.lines() }); // unsigned: winget's codes are HRESULTs
    };
    child.on('error', failStart);
    child.on('exit', (code) => {
      job.hasEnded = true;
      drain = setTimeout(() => end(code), DRAIN_MS);
    });
    child.on('close', end);
  });
}

async function settled(tool: WingetTool, { settle, log }: WingetJobDeps): Promise<boolean> {
  try {
    return await settle(tool);
  } catch (err) {
    log.error(`install ${tool}: the machine was not read again: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** The one runner of the daemon's Windows installs. */
export function createWingetJobs(deps: WingetJobDeps): WingetJobs {
  const { log } = deps;
  const states = new Map<WingetTool, MachineInstallState>();
  let current: Job | undefined;
  let isClosed = false;
  const publish = (tool: WingetTool, state: MachineInstallState): void => {
    states.set(tool, state);
    log.info(`install ${tool}: ${state.state}${state.state === 'failed' ? ` (exit ${state.exitCode ?? 'none'})` : ''}`);
    deps.onState(tool, state);
  };
  // Never rejects: it is voided
  const run = async (job: Job, command: readonly string[]): Promise<void> => {
    const ended = await runWinget(job, command, deps);
    const found = isClosed ? false : await settled(job.tool, deps);
    current = undefined;
    if (!isClosed) publish(job.tool, endState(job.isCancelled, ended, found));
  };
  const kill = (job: Job): void => void killTree(job.child?.pid, deps.platform);
  return {
    isAvailable: () => deps.find() !== undefined,
    // One synchronous step up to the spawn: a second request always meets `current`, and no cancel falls between the two
    start: (tool) => {
      const command = deps.find();
      if (command === undefined) return 'no_winget';
      if (current !== undefined || isClosed) return 'install_running'; // closed: the server still answers for a while, and nobody would kill it
      current = { tool, isCancelled: false, hasEnded: false };
      publish(tool, { state: 'running' });
      void run(current, command);
      return 'started';
    },
    cancel: (tool) => {
      if (current?.tool !== tool || current.hasEnded) return;
      current.isCancelled = true;
      kill(current);
    },
    running: () => current?.tool,
    stateOf: (tool) => states.get(tool),
    close: () => {
      isClosed = true;
      if (current !== undefined && !current.hasEnded) kill(current);
    },
  };
}
