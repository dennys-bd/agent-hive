// The seed's test suite (#1100): run by the evaluation in the eval worktree of the run's branch, through spawnShell (CLAUDE.md's fourth
// deliberate shell string). Only the exit status counts; the output's last lines say why a suite failed.
import { writeFile } from 'node:fs/promises';
import type { BenchTestsResult } from '../types.js';
import { SAMPLE_STOP_GRACE_MS, type SampleChild, type SpawnSample, spawnShell, type StopDeps, stopSample } from './browser.js';

export const LOG_LINES = 200; // eval/tests.log
export const STORED_LINES = 40; // the result in state.json
export const LINE_MAX = 2000; // a stream with no newline must not grow without bound
export const DRAIN_GRACE_MS = 2000; // how long the pipes get to drain after the shell exited
const FILE_MODE = 0o600;
const ANSI = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

export interface TestsDeps {
  spawnSample: SpawnSample;
  kill: StopDeps['kill'];
  logFile: string; // runs/<token>/eval/tests.log
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal; // a Quit stops the group: a detached suite would outlive the Hive
  graceMs?: number;
  drainMs?: number; // tests' seam: DRAIN_GRACE_MS
  schedule?(ms: number, fire: () => void): () => void; // tests' seam: the timeout's timer, answering its cancel
}

const timer = (ms: number, fire: () => void): (() => void) => {
  const handle = setTimeout(fire, ms);
  return () => clearTimeout(handle);
};

/** The output's lines, the last entry the open one, so a chunk that ends mid-line continues it; at most max + 1 entries are kept, each cut at LINE_MAX. */
export function appendTail(lines: readonly string[], chunk: string, max: number): string[] {
  const [first = '', ...rest] = chunk.replace(ANSI, '').split('\n');
  return [...lines.slice(0, -1), `${lines.at(-1) ?? ''}${first}`, ...rest].map((line) => line.slice(0, LINE_MAX)).slice(-(max + 1));
}

// A trailing newline leaves an empty open line, which is no line of the output
const closedLines = (lines: readonly string[]): string[] => (lines.at(-1) === '' ? lines.slice(0, -1) : [...lines]).slice(-LOG_LINES);

// ponytail: the outcome is the exit, never close: close waits for every holder of the pipes, and a process that left the group (setsid) or a
// background job keeps them open for good. After the exit the group is stopped and the pipes get DRAIN_GRACE_MS; a daemon that outlives both is left
const exited = (child: SampleChild, onExit: () => void): Promise<'exit' | 'error'> =>
  new Promise((resolve) => {
    child.once('exit', () => { onExit(); resolve('exit'); });
    child.once('error', () => { onExit(); resolve('error'); }); // a failed spawn emits error, and maybe never exit
  });

function outcome(end: 'exit' | 'error', exitCode: number | null, timedOutAfterMs: number | undefined, tail: string): BenchTestsResult {
  if (end === 'error') return { passed: false, exitCode: null, reason: 'not-started', tail };
  if (timedOutAfterMs !== undefined) return { passed: false, exitCode: null, reason: 'timeout', tail };
  if (exitCode === null) return { passed: false, exitCode: null, reason: 'stopped', tail };
  return exitCode === 0 ? { passed: true, exitCode, tail } : { passed: false, exitCode, tail };
}

// close may come before the exit is handled, so the caller listens from the spawn on
const drained = (closed: Promise<void>, ms: number): Promise<void> =>
  new Promise((resolve) => {
    const handle = setTimeout(resolve, ms);
    void closed.then(() => { clearTimeout(handle); resolve(); });
  });

/** One run of the seed's test command (#1100): passed on exit 0. A timeout or an abort stops the process group as stopSample stops the sample. */
export async function runTests(command: string, cwd: string, timeoutMs: number, deps: TestsDeps): Promise<BenchTestsResult> {
  let child: SampleChild;
  try {
    child = spawnShell(command, cwd, 'pipe', deps.spawnSample, deps.env);
  } catch { // spawn throws on an argument it refuses (a NUL) instead of emitting error
    await writeFile(deps.logFile, '', { mode: FILE_MODE });
    return outcome('error', null, undefined, '');
  }
  let lines: string[] = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8');
    stream?.on('data', (chunk: string) => { lines = appendTail(lines, chunk, LOG_LINES); });
  }
  const closed = new Promise<void>((resolve) => { child.once('close', () => resolve()); });
  let hasExited = false;
  let timedOut = false;
  const end = exited(child, () => { hasExited = true; });
  const stopDeps = { kill: deps.kill, graceMs: deps.graceMs ?? SAMPLE_STOP_GRACE_MS };
  const stop = (): void => { void stopSample(child, stopDeps); };
  const cancel = (deps.schedule ?? timer)(timeoutMs, () => { if (!hasExited) { timedOut = true; stop(); } });
  deps.signal?.addEventListener('abort', stop, { once: true });
  if (deps.signal?.aborted === true) stop(); // an abort before the listener never fires it
  const how = await end;
  cancel();
  deps.signal?.removeEventListener('abort', stop);
  await stopSample(child, stopDeps); // leftovers such as `server &`; nothing to do when the group is gone
  await drained(closed, deps.drainMs ?? DRAIN_GRACE_MS);
  child.stdout?.destroy();
  child.stderr?.destroy();
  const kept = closedLines(lines);
  await writeFile(deps.logFile, kept.join('\n'), { mode: FILE_MODE });
  return outcome(how, child.exitCode, timedOut ? timeoutMs : undefined, kept.slice(-STORED_LINES).join('\n'));
}
