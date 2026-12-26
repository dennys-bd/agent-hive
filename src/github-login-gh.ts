// #960: a GitHub login added through gh's browser login. gh runs on pipes, never in a pty: with stdin not a TTY it asks nothing and never
// offers to set up git (probed on gh 2.97). Its GH_CONFIG_DIR is a scratch dir of the Hive's home, so the machine's hosts.yml is never
// opened. One add at a time; what gh prints lives in memory only, for the code and the URL.
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { join } from 'node:path';
import { resolveExec } from './exec-path.js';
import { childEnv, cliEnv, GITHUB_HOST, TOKEN_CHARS } from './github-token.js';
import type { Logger } from './log.js';
import { type Exec, type GithubAddStatus, LOCAL_MACHINE, type MachineId } from './types.js';

// --hostname and --git-protocol close the two prompts gh would otherwise need; --insecure-storage writes the token into the scratch hosts.yml
export const GH_LOGIN_ARGS: readonly string[] = ['auth', 'login', '--web', '--insecure-storage', '--hostname', GITHUB_HOST, '--git-protocol', 'https'];
export const GH_TOKEN_ARGS: readonly string[] = ['auth', 'token', '--hostname', GITHUB_HOST];
export const GH_TOKEN_TIMEOUT_MS = 10_000;
export const GH_CLOSE_MS = 2_000; // a quit waits no longer than this for a distro's folder to go (#1335)
export const GH_ADD_TIMEOUT_MS = 10 * 60 * 1000; // a forgotten add never holds gh until the daemon restarts
const OUTPUT_CHARS = 16 * 1024;
const SCRATCH_MODE = 0o700; // gh writes the token into it
const REMOVE = { recursive: true, force: true } as const;
const CODE = /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/;
const URL_RUN = /https:\/\/\S+(?=\s)/;

export type SpawnGh = (file: string, args: string[], options: SpawnOptions) => ChildProcess;
export interface GhLoginFs {
  mkdir(path: string, options: { mode: number }): Promise<unknown>;
  rm(path: string, options: { recursive: true; force: true }): Promise<void>;
}

export type GhChild = Pick<ChildProcess, 'stdout' | 'stderr' | 'kill' | 'on'>;
/** Where one `gh auth login` runs (#1335): this computer, or a distro (src/wsl/distro-login.ts). */
export interface GhLoginPlace {
  machine: MachineId; // for the log
  makeDir(): Promise<void>; // the scratch GH_CONFIG_DIR: empty, and this user's only
  removeDir(): Promise<void>;
  spawn(): GhChild; // synchronous, so the add listens in the same turn
  token(): Promise<string>; // what gh auth token printed
}

export interface LocalGhDeps {
  spawn: SpawnGh; // node:child_process's; tests replace it
  exec: Exec; // gh auth token
  env: () => NodeJS.ProcessEnv; // the daemon's minus the Hive's own (withoutHiveEnv), read at each start (#1337)
  platform: NodeJS.Platform;
  home: string;
  fs: GhLoginFs;
}

export interface GithubAddDeps {
  place: () => Promise<GhLoginPlace | undefined>; // asked at each start; undefined: no ready machine has gh
  store: (token: string) => Promise<string>; // the device flow's: answers the login the token is kept under
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
}

export interface GithubAdd {
  start(): GithubAddStatus | undefined; // undefined: an add is pending already, and goes on
  status(): GithubAddStatus;
  cancel(): void; // nothing pending: no change
  close(): Promise<void>; // the daemon's close: a pending gh is killed; settles once its scratch dir is removed, or after GH_CLOSE_MS with a distro's
}

/** The one scratch GH_CONFIG_DIR of this computer: one add at a time, so one fixed path is enough. */
export const scratchDir = (home: string): string => join(home, 'gh-login');

/** This computer, built at each start: the env is read then. */
export function localGhPlace({ spawn, exec, env: read, platform, home, fs }: LocalGhDeps): GhLoginPlace {
  const dir = scratchDir(home);
  // GH_TOKEN and its kin removed: gh refuses to log in while GH_TOKEN is set; GH_DEBUG would put its HTTP traffic in the output we read
  const env = childEnv(read(), { ...cliEnv(), GH_DEBUG: undefined, DEBUG: undefined, GH_CONFIG_DIR: dir });
  return {
    machine: LOCAL_MACHINE,
    makeDir: async () => {
      await fs.rm(dir, REMOVE); // what a crash left
      await fs.mkdir(dir, { mode: SCRATCH_MODE });
    },
    removeDir: () => fs.rm(dir, REMOVE),
    spawn: () => {
      const command = resolveExec('gh', GH_LOGIN_ARGS, { platform, env });
      return spawn(command.file, [...command.args], {
        env: { ...env, ...command.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments,
      });
    },
    token: async () => (await exec('gh', [...GH_TOKEN_ARGS], { env, timeout: GH_TOKEN_TIMEOUT_MS })).stdout,
  };
}

type Ended = Extract<GithubAddStatus, { state: 'connected' | 'failed' | 'cancelled' }>;
type FailReason = Extract<GithubAddStatus, { state: 'failed' }>['reason'];

// One add's process state. isEnded: exited, cancelled, timed out or failed to start, so a late place, chunk, exit or timer changes nothing
interface Flow { place?: GhLoginPlace; child?: GhChild; output: string; code?: string; url?: string; timer?: ReturnType<typeof setTimeout>; isEnded: boolean }
// The flow while one runs (or reads and stores its token), else how the last one ended; fs: the scratch dirs' steps, in turn; isLocal: all
// of them so far were this computer's
interface AddState { flow?: Flow; ended: GithubAddStatus; fs: Promise<void>; isLocal: boolean }

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const failed = (reason: FailReason): Ended => ({ state: 'failed', reason });
const pendingOf = (f: Flow): GithubAddStatus =>
  ({ state: 'pending', ...(f.code === undefined ? {} : { code: f.code }), ...(f.url === undefined ? {} : { url: f.url }) });

// Every removal and the start's making run one after another: an end's removal never lands on the next add's fresh dir
function queueFs(s: AddState, op: () => Promise<unknown>): Promise<void> {
  const next = s.fs.then(op).then(() => undefined);
  s.fs = next.catch(() => undefined);
  return next;
}

// A removal that fails is logged: the status is the add's end, never its cleanup's. No place yet: nothing was made
function removeScratch(s: AddState, f: Flow, log: GithubAddDeps['log']): void {
  const { place } = f;
  if (place === undefined) return;
  queueFs(s, () => place.removeDir()).catch((err: unknown) => {
    log.warn(`github login add: the scratch dir not removed: ${errorMessage(err)}`);
  });
}

function logEnd(log: GithubAddDeps['log'], next: Ended, detail: string): void {
  if (next.state === 'failed') log.warn(`github login add failed (${next.reason}${detail})`);
  else if (next.state === 'connected') log.info(`github login add connected: ${next.login}`);
  else log.info('github login add cancelled');
}

// The one move out of pending, only for the flow that is still the add's; the scratch dir goes with it
function finish(s: AddState, deps: GithubAddDeps, f: Flow, next: Ended, detail = ''): void {
  if (s.flow !== f) return;
  s.flow = undefined; // gh's words go with it
  s.ended = next;
  logEnd(deps.log, next, detail);
  removeScratch(s, f, deps.log);
}

// Marked ended before the kill, since a child may exit inside kill()
function stop(f: Flow, log: GithubAddDeps['log']): void {
  f.isEnded = true;
  clearTimeout(f.timer);
  try {
    f.child?.kill();
  } catch (err) {
    log.warn(`github login add: gh not killed: ${errorMessage(err)}`);
  }
}

// A start that cannot run gh: no machine has it, it is found nowhere on win32, an ENOENT error event, or a scratch dir that cannot be made.
// A distro that goes away is an error event too (#1345)
function failStart(s: AddState, deps: GithubAddDeps, f: Flow, reason: FailReason, detail = ''): void {
  if (f.isEnded) return;
  stop(f, deps.log);
  finish(s, deps, f, failed(reason), detail);
}

// gh's own words, the last 16 KiB, read for the code and the URL only; neither is the token
function read(f: Flow, chunk: string): void {
  if (f.isEnded) return;
  f.output = (f.output + chunk).slice(-OUTPUT_CHARS);
  f.code ??= CODE.exec(f.output)?.[1];
  f.url ??= URL_RUN.exec(f.output)?.[0];
}

// gh reads its own file, so the Hive never parses hosts.yml for a token. A failed or malformed read is no token
async function readToken({ place }: Flow): Promise<string | undefined> {
  const token = (await place?.token().catch(() => ''))?.trim() ?? '';
  return TOKEN_CHARS.test(token) ? token : undefined;
}

// After exit 0: the token, then the device flow's store, which keys the login by what the token's viewer answers
async function collect(s: AddState, deps: GithubAddDeps, f: Flow): Promise<void> {
  const token = await readToken(f);
  if (token === undefined) return finish(s, deps, f, failed('token'), ', exit 0');
  if (s.flow !== f) return; // closed while gh auth token ran: a stopped add never stores
  try {
    const login = await deps.store(token);
    finish(s, deps, f, { state: 'connected', login });
  } catch (err) {
    deps.log.error(`github login add: not stored: ${errorMessage(err)}`);
    finish(s, deps, f, failed('store'), ', exit 0');
  }
}

function exited(s: AddState, deps: GithubAddDeps, f: Flow, code: number | null, signal: NodeJS.Signals | null): void {
  if (f.isEnded) return;
  f.isEnded = true; // the process is gone: nothing to kill, and a cancel now leaves the end to the token's read and store
  clearTimeout(f.timer);
  if (code === 0) return void collect(s, deps, f);
  finish(s, deps, f, failed('exited'), `, exit ${code ?? signal}`);
}

// The machine, its scratch dir, then gh; an end during any of them starts nothing more. The pick is not in the dirs' queue, which close()
// waits for. exit, not close: a browser gh opens may inherit the pipes and hold close back
async function run(s: AddState, deps: GithubAddDeps, f: Flow): Promise<void> {
  const place = await deps.place();
  if (f.isEnded) return;
  if (place === undefined) return failStart(s, deps, f, 'missing');
  deps.log.info(`github login add on ${place.machine}`);
  f.place = place;
  s.isLocal = s.isLocal && place.machine === LOCAL_MACHINE; // stays false: a distro's removal may still be in the queue
  try {
    await queueFs(s, () => place.makeDir());
  } catch (err) {
    return failStart(s, deps, f, 'exited', `, scratch: ${errorMessage(err)}`);
  }
  if (f.isEnded) return; // cancelled or timed out while the dir was made: that end queued the removal behind the making
  const child = place.spawn();
  f.child = child;
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8');
    stream?.on('data', (chunk: string) => read(f, chunk));
  }
  child.on('error', (err) => failStart(s, deps, f, 'exited', `, spawn: ${errorMessage(err)}`));
  child.on('exit', (code, signal) => exited(s, deps, f, code, signal));
}

function begin(s: AddState, deps: GithubAddDeps): GithubAddStatus {
  deps.log.info('github login add started');
  const f: Flow = { output: '', isEnded: false };
  s.flow = f;
  f.timer = setTimeout(() => failStart(s, deps, f, 'timeout'), GH_ADD_TIMEOUT_MS); // it bounds the pick too
  run(s, deps, f).catch((err: unknown) => failStart(s, deps, f, 'exited', `, spawn: ${errorMessage(err)}`));
  return pendingOf(f);
}

async function atMost(ms: number, work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}

/** The one GitHub login add of the daemon (#960). Its state is process state, never persisted: a restart reads idle. */
export function createGithubAdd(deps: GithubAddDeps): GithubAdd {
  const s: AddState = { ended: { state: 'idle' }, fs: Promise.resolve(), isLocal: true };
  return {
    start: () => (s.flow === undefined ? begin(s, deps) : undefined),
    status: () => (s.flow === undefined ? s.ended : pendingOf(s.flow)),
    cancel: () => {
      const f = s.flow;
      if (f === undefined || f.isEnded) return; // gh exited 0: the token's read and store end it
      stop(f, deps.log);
      finish(s, deps, f, { state: 'cancelled' });
    },
    close: async () => {
      const f = s.flow;
      if (f !== undefined) {
        if (!f.isEnded) stop(f, deps.log);
        s.flow = undefined;
        removeScratch(s, f, deps.log);
      }
      // a distro that does not answer never holds the quit (#1335): what stays goes at its helper's next start
      await (s.isLocal ? s.fs : atMost(GH_CLOSE_MS, s.fs));
    },
  };
}
