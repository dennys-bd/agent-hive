// #1083: a run's clone lives under the Hive home, which no trust entry of ~/.claude.json covers, so every Claude worker of a run stops on
// Claude Code's folder-trust screen with no hook and no transcript. A live run's Hive answers that screen for its own workers through the pty
// (Claude Code then records the trust for that cwd itself), and ends a worker still silent 5 minutes after its launch as a failed start.
import { isInside } from '../ide.js';
import type { Logger } from '../log.js';
import type { Machine, MachinePty } from '../machine.js';
import { plainScreen } from '../screen-text.js';
import type { AgentId, Effect, HiveEvent, Worker } from '../types.js';
import { runClone } from './git.js';
import type { RunMode } from './run-mode.js';

const NO = 'No, exit';
const YES = 'Yes, I trust this'; // "folder", or "repository" in a git worktree, where every worker of a run starts (2.1.358)
/** The screen's two options, not its question, which 2.1.358 reworded. Both must appear: one alone could be any output that quotes the
 *  prompt. */
export const TRUST_SCREEN_PHRASES = [NO, YES] as const;
export const STARTUP_LIVENESS_MS = 5 * 60_000;
export const SCREEN_TAIL_CHARS = 16 * 1024;
// A key sent while the screen still draws is lost: the answer waits until the output has been quiet this long
export const ANSWER_SETTLE_MS = 1_000;
export const KEY_GAP_MS = 300;
const ENTER = '\r';
const DOWN = '\x1b[B';
const MINUTE_MS = 60_000;

/** The renderer may draw a cursor move where a space goes, which plainScreen turns into more than one space. */
export const isTrustScreen = (plain: string): boolean => {
  const words = plain.replace(/\s+/g, ' ');
  return TRUST_SCREEN_PHRASES.every((phrase) => words.includes(phrase));
};

/** The keys that pick "Yes": Claude Code 2.1.334 lists "No, exit" first, under the cursor, so Enter alone would leave.
 *  The last render counts, since the tail may hold an older one. */
export const trustKeys = (plain: string): string[] => {
  const words = plain.replace(/\s+/g, ' ');
  const no = words.lastIndexOf(NO);
  return no !== -1 && no < words.lastIndexOf(YES) ? [DOWN, ENTER] : [ENTER];
};

export type SetTimer = (fire: () => void, ms: number) => () => void;

export interface StartupDeps {
  dispatch(event: HiveEvent): Promise<Effect[]>;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  worker(ptyId: string): Pick<Worker, 'seenAt'> | undefined; // undefined: no worker holds the run any more
  setTimer?: SetTimer; // tests drive the liveness guard without waiting
}

export interface StartupRun {
  ptyId: string;
  agent: AgentId;
  cwd: string;
  trustRoot: string; // the run's own folder: nothing outside it is ever trusted
  machine: { pty: Pick<MachinePty, 'subscribe' | 'write' | 'kill'>; paths: Machine['paths'] };
}

const realTimer: SetTimer = (fire, ms) => {
  const timer = setTimeout(fire, ms);
  timer.unref(); // a run's daemon never stays up for a guard
  return () => clearTimeout(timer);
};

// Codex and Copilot get their trust another way (agents/codex.ts, agents/copilot-trust.ts); the guard alone covers them
const answerable = (run: StartupRun): boolean => run.agent === 'claude' && isInside(run.trustRoot, run.cwd, run.machine.paths);

// Still the worker's run and no hook yet: the run is stuck before its first turn
const silent = (deps: StartupDeps, ptyId: string): boolean => {
  const worker = deps.worker(ptyId);
  return worker !== undefined && worker.seenAt === undefined;
};

// spawnFailed before the kill, so the run ends with this reason and not as an exit without hive_done
async function endSilent(deps: StartupDeps, run: StartupRun): Promise<void> {
  if (!silent(deps, run.ptyId)) return;
  const minutes = STARTUP_LIVENESS_MS / MINUTE_MS;
  deps.log.warn(`benchmark: no sign of life run=${run.ptyId} ${minutes} min after launch`);
  try {
    await deps.dispatch({ type: 'spawnFailed', ptyId: run.ptyId, message: `no sign of life ${minutes} min after launch: a startup screen may be waiting` });
  } catch (err) {
    deps.log.error(`benchmark: spawnFailed not dispatched run=${run.ptyId}: ${err instanceof Error ? err.message : String(err)}`);
  }
  run.machine.pty.kill(run.ptyId);
}

// Each key only while the run is still silent: once the session runs, an Enter would send a turn
function sendKeys(deps: StartupDeps, run: StartupRun, keys: string[], later: SetTimer, onTimer: (cancel: () => void) => void): void {
  const [key, ...rest] = keys;
  if (key === undefined || !silent(deps, run.ptyId)) return;
  run.machine.pty.write(run.ptyId, key);
  if (rest.length > 0) onTimer(later(() => sendKeys(deps, run, rest, later, onTimer), KEY_GAP_MS));
}

/** One worker's startup (spec decisions 4 to 8): its output's tail matched until the answer, its first hook, its exit or the guard; the
 *  liveness guard armed until its exit. Each chunk reads seenAt first: once the session runs, an Enter would send a turn. */
export function watchStartup(deps: StartupDeps, run: StartupRun): void {
  const { ptyId, machine } = run;
  const later = deps.setTimer ?? realTimer;
  let watching = answerable(run);
  let tail = '';
  let cancelAnswer = (): void => undefined;
  const answer = (): void => {
    watching = false;
    if (!silent(deps, ptyId)) return; // the session started during the wait: nothing to answer
    deps.log.info(`benchmark: answered the folder-trust screen run=${ptyId} cwd=${run.cwd}`);
    sendKeys(deps, run, trustKeys(plainScreen(tail)), later, (cancel) => { cancelAnswer = cancel; });
  };
  const onData = (data: string): void => {
    if (!watching) return;
    if (!silent(deps, ptyId)) { watching = false; cancelAnswer(); return; }
    tail = (tail + data).slice(-SCREEN_TAIL_CHARS);
    if (!isTrustScreen(plainScreen(tail))) return;
    cancelAnswer(); // more output: the screen may still be drawing
    cancelAnswer = later(answer, ANSWER_SETTLE_MS);
  };
  let cancel = (): void => undefined;
  let unsubscribe: (() => void) | undefined;
  let exited = false;
  const onExit = (): void => { exited = true; watching = false; cancel(); cancelAnswer(); unsubscribe?.(); };
  unsubscribe = machine.pty.subscribe(ptyId, onData, onExit);
  if (unsubscribe === undefined) return; // no pty: its start failed, and onSpawnFailed already freed the worker
  // An ended pty's subscribe calls onExit before it returns, while cancel is still the no-op: no timer for a run already gone
  if (exited) { unsubscribe(); return; }
  cancel = later(() => {
    watching = false;
    cancelAnswer();
    void endSilent(deps, run);
  }, STARTUP_LIVENESS_MS);
}

/** What the spawner knows of a stage run: the trust root is the guard's own. */
export type SpawnedRun = Omit<StartupRun, 'trustRoot'>;

/** Only a live benchmark run's Hive guards its workers (spec decision 2): none for a normal Hive, whose worktrees sit under a checkout the
 *  user trusted, and none for a frozen run, which starts nothing. The trust root is the experiment's clone, where the run's worktrees are. */
export function startupGuard(mode: RunMode | undefined, deps: StartupDeps): ((run: SpawnedRun) => void) | undefined {
  if (mode === undefined || mode.marker.frozen) return undefined;
  const trustRoot = runClone(mode.home);
  return (run) => watchStartup(deps, { ...run, trustRoot });
}
