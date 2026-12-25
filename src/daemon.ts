// The daemon launcher shared by bin/hive.js and the viewer (main.ts). Plain Node: no electron, no server.ts (Express) import.
// `home` is always hiveHome() of the environment the daemon inherits (XDG_CONFIG_HOME or HIVE_HOME, #310): run.js boots that same home, so the probe finds it there.
import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE } from './config.js';
import { type BootFailure, failureOf, takeBootError } from './daemon-boot-error.js';
import { appCacheDir, copyName, extractedLaunch, isAppImage, type Launch, withoutMount } from './daemon-appimage.js';
import { lockAgeMs, pidExists, readDaemonPort, readDaemonSecret, readLockPid, WAIT_MS } from './daemon-files.js';
import { LOG_FILE } from './log.js';
import { pathsOf } from './machine.js';
import { isOpenWork, NO_OPEN_WORK } from './open-work.js';
import { samePath } from './same-path.js';
import { SECRET_HEADER } from './secret.js';
import { clean, CONTROL_CHARACTERS, FORMAT_CHARS, isUpdateLine } from './start-failure.js';
import { type LivePty, type OpenWork, type OpenWorkItem, type Signal, type Theme, THEMES } from './types.js';

export { readDaemonPort as daemonPort } from './daemon-files.js';

export type Probe = { status: 'free' } | { status: 'hive'; home: string } | { status: 'foreign' };

/** Where this home's daemon listens and what opens it (#466, #467): hive.port and hive.secret. */
export interface DaemonAddress {
  port: number;
  secret: string;
}

/** What ensureDaemon answers: the port and the secret it probed together (#467), and the pid of a daemon started by this call. */
export interface StartedDaemon extends DaemonAddress {
  pid?: number;
}

export type BootOutcome = 'timeout' | 'exited' | 'notSpawned';

/** How a start ended without a daemon (#1321). `pid`: the child it spawned, so a caller that must not leave it behind can end it (#786).
 *  `failure`: what the daemon said before it died, or why it was not spawned. `pending`, with timeout only: the pid the next try waits for. */
export interface BootEnd {
  outcome: BootOutcome;
  pid?: number;
  failure?: BootFailure;
  pending?: number;
}

/** A start that gave no daemon: nothing was spawned, the child died, or WAIT_MS passed with it still running. */
export class DaemonBootError extends Error {
  readonly outcome: BootOutcome;
  readonly pid: number | undefined;
  readonly failure: BootFailure | undefined;
  readonly pending: number | undefined;
  constructor(message: string, { outcome, pid, failure, pending }: BootEnd, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DaemonBootError';
    this.outcome = outcome;
    this.pid = pid;
    this.failure = failure;
    this.pending = pending;
  }
}

export type DaemonStatus =
  | { state: 'running' }
  | { state: 'setup'; reason?: string }
  | { state: 'stopped'; reason?: string } // reason: lastLogError of hive.log
  | { state: 'blocked'; reason: string };

const RUN_JS = new URL('./run.js', import.meta.url); // the daemon is always the build next to this module
const PACKAGE_JSON = new URL('../../package.json', import.meta.url); // from dist/src/: the packaged app's manifest, whose version names the copy
const PROBE_TIMEOUT_MS = 1000;
const STOP_TIMEOUT_MS = 5000; // the answer comes before close() runs, so a daemon that takes longer is not ours to wait for
const POLL_MS = 200;
const LOG_TAIL_LINES = 20;
const NOT_RUNNING = 'Agent Hive não está em execução';
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const UI_HEADER = 'x-hive-ui'; // mirrors UI_HEADER in server-facts.ts, which cannot be imported here (it pulls Express into the CLI)
const HOME_MODE = 0o700; // the home holds the log, the prompts and the credentials
// hive.log markers (#194): hive.ts's boot line (hive and setup mode), server.ts's POST /stop line, log.ts's ERROR tag
const BOOT_MARK = ' boot home=';
const STOP_MARK = 'stop requested';
const ERROR_LINE = /^\S+ ERROR (.*)$/;

const logPath = (home: string): string => join(home, LOG_FILE);
const settingsUrl = (port: number): string => `http://127.0.0.1:${port}/settings`;
// Every request carries this boot's secret (#467); the daemon refuses anything without it
const secretHeaders = (secret: string, extra: Record<string, string> = {}): Record<string, string> => ({ [SECRET_HEADER]: secret, ...extra });

// hive.config.json as parsed JSON, undefined when missing or unreadable: the launcher and the window read single keys of it raw, before and
// without parseConfig. The daemon reports a bad file on boot; these readers just fall back to the default.
function rawConfig(home: string): unknown {
  try {
    return JSON.parse(readFileSync(join(home, CONFIG_FILE), 'utf8'));
  } catch {
    return undefined;
  }
}

/** The theme of `hive.config.json` for the windows' first paint (#296): system when the file is missing, unparsable or names no theme. Never throws. */
export function configuredTheme(home: string): Theme {
  const raw = rawConfig(home);
  const theme = typeof raw === 'object' && raw !== null ? (raw as { theme?: unknown }).theme : undefined;
  return THEMES.includes(theme as Theme) ? (theme as Theme) : 'system';
}

const isRefused = (err: unknown): boolean => (err as { cause?: { code?: string } } | undefined)?.cause?.code === 'ECONNREFUSED';

/** What holds the port: nothing (refused), a Hive (its home, control characters stripped), or something else (any other answer, a 403 to
 *  this secret, a timeout, a reset). */
export async function probe(port: number, secret: string): Promise<Probe> {
  let res: Response;
  try {
    // redirect: 'error': whoever holds the port must answer itself, never send the probe somewhere else
    res = await fetch(settingsUrl(port), { headers: secretHeaders(secret), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: 'error' });
  } catch (err) {
    return isRefused(err) ? { status: 'free' } : { status: 'foreign' }; // only a refused connection means free
  }
  if (res.status === HTTP_FORBIDDEN) {
    // a daemon whose secret is not the recorded one (#467): hive.secret belongs to another boot, so this one is not ours to talk to
    await res.body?.cancel();
    return { status: 'foreign' };
  }
  const body: unknown = await res.json().catch(() => undefined);
  const home = typeof body === 'object' && body !== null ? (body as { home?: unknown }).home : undefined;
  return typeof home === 'string' ? { status: 'hive', home: clean(home) } : { status: 'foreign' };
}

// Both paths compared through their real path: a temp dir on macOS is reached through /var -> /private/var, and on Windows the native
// realpath also expands an 8.3 short name (RUNNER~1); samePath then ignores the drive letter's case and the separator (#640).
function sameHome(a: string, b: string): boolean {
  try {
    return samePath(realpathSync.native(a), realpathSync.native(b), pathsOf(process.platform));
  } catch {
    return false; // the other Hive's home may not even exist here
  }
}

/** hive.port and hive.secret as this home recorded them; undefined when either is missing: no daemon to reach (#466, #467). */
export function recordedDaemon(home: string): DaemonAddress | undefined {
  // The reverse of the daemon's write order (hive.port, then hive.secret): a boot landing between the two reads pairs its new port with the
  // old secret, which the probe refuses, never a new secret with an old port, which could hand the new secret to whoever holds that port.
  const secret = readDaemonSecret(home);
  const port = readDaemonPort(home);
  return port === undefined || secret === undefined ? undefined : { port, secret };
}

/** True when this home's Hive answers at `daemon` (#466, #467). None recorded, a refused port, a foreign program, a 403 to the secret or
 *  another home's Hive are all "not ours": a new daemon of this home moves to another port instead of refusing. */
export async function isOurHive(daemon: DaemonAddress | undefined, home: string): Promise<boolean> {
  if (daemon === undefined) return false;
  const seen = await probe(daemon.port, daemon.secret);
  return seen.status === 'hive' && sameHome(seen.home, home);
}

/** The recorded address when this home's Hive answers there; undefined when nothing of ours does (#466, #467). Read once per client call:
 *  the request that follows uses the same port and secret. */
export async function ourDaemon(home: string): Promise<DaemonAddress | undefined> {
  const daemon = recordedDaemon(home);
  return (await isOurHive(daemon, home)) ? daemon : undefined;
}

// Reads every 200 ms until `read` answers, up to 30 s; `gone` ends the wait early (the child exited)
async function pollFor<T>(read: () => Promise<T | undefined>, gone: () => boolean = () => false): Promise<T | undefined> {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (gone()) return undefined;
    const value = await read();
    if (value !== undefined) return value;
    await sleep(POLL_MS);
  }
  return undefined;
}

// The last lines of the log, each stripped of control characters: they carry task titles, hook names and gh stderr, and the
// tail goes straight to the terminal.
function logTail(log: string): string {
  try {
    return readFileSync(log, 'utf8').trimEnd().split('\n').slice(-LOG_TAIL_LINES)
      .map((line) => line.replace(CONTROL_CHARACTERS, '')).join('\n');
  } catch {
    return '';
  }
}

/** The env of the daemon it starts: the parent's, ELECTRON_RUN_AS_NODE (an Electron execPath runs run.js as plain Node) and, from the
 *  viewer, HIVE_LOCALE (#242): its app.getLocale(), which run.js hands to bootHive so the main window and the menus pick the same language.
 *  Minus APPIMAGE, APPDIR and every path-list entry under APPDIR (#1161): they name the launcher's FUSE mount, which the daemon outlives. */
export function daemonEnv(env: NodeJS.ProcessEnv, locale?: string): NodeJS.ProcessEnv {
  const { APPIMAGE: _appImage, APPDIR: appDir, ...plain } = env;
  const rest = appDir !== undefined && posix.isAbsolute(appDir) ? withoutMount(env, appDir) : plain;
  return { ...rest, ELECTRON_RUN_AS_NODE: '1', ...(locale === undefined ? {} : { HIVE_LOCALE: locale }) };
}

// What runs the daemon: this process's executable on the build next to this module, or, inside an AppImage (#1161), the same pair in a
// copy outside the FUSE mount, which the runtime unmounts once the process that launched the AppImage exits. Processes the daemon starts
// later from its own process.execPath (ptys, the LSP mux) inherit the copy.
function daemonLaunch(): Launch {
  const runJs = fileURLToPath(RUN_JS);
  const appDir = process.env.APPDIR;
  if (!isAppImage(process.platform, process.env) || appDir === undefined) return { execPath: process.execPath, runJs };
  const { version } = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as { version: unknown };
  if (typeof version !== 'string') throw new Error(`no version in ${fileURLToPath(PACKAGE_JSON)}`);
  // the file's size and mtime too: a rebuild at the same version must not reuse the older build's copy
  const name = copyName(version, statSync(process.env.APPIMAGE ?? appDir));
  // real path: execPath and import.meta.url are, and an APPDIR exported through a symlink would otherwise look like neither is inside it
  return extractedLaunch(realpathSync(appDir), appCacheDir(process.env, homedir()), name, process.execPath, runJs);
}

// run.js detached, stdout/stderr appended to hive.log, like the Electron process was. process.execPath is Node from the CLI and
// Electron from the viewer: ELECTRON_RUN_AS_NODE makes both run run.js as plain Node. spawn() dups the fd into the child before
// it returns, so the parent's copy is closed right away, whether or not the child comes up.
function spawnDaemon(home: string, locale?: string): ChildProcess {
  mkdirSync(home, { recursive: true, mode: HOME_MODE });
  const launch = daemonLaunch(); // before the log is opened: a copy that fails leaves no fd behind
  const fd = openSync(logPath(home), 'a', 0o600); // the log is only for this user
  try {
    return spawn(launch.execPath, [launch.runJs], { // no argument: run.js boots hiveHome() (#202)
      detached: true, // it outlives the CLI: on win32 that means breaking away from libuv's job
      windowsHide: true, // #637: no console window for the daemon on win32
      stdio: ['ignore', fd, fd],
      env: daemonEnv(process.env, locale),
    });
  } finally {
    closeSync(fd);
  }
}

// A daemon launched alongside won the lock (#466): the lock names a live pid that is not this child's, so the wait goes on for it. Only a
// young lock counts: the file keeps a dead daemon's pid after a crash (#479), and a reused pid would keep a failed start waiting the whole 30 s.
function rivalHolds(home: string, child: number | undefined): boolean {
  const pid = readLockPid(home);
  return pid !== undefined && pid !== child && pidExists(pid) && lockAgeMs(home) < WAIT_MS;
}

function notSpawned(cause: unknown, pid?: number): DaemonBootError {
  const err = cause instanceof Error ? cause : new Error(String(cause));
  return new DaemonBootError(err.message, { outcome: 'notSpawned', pid, failure: failureOf(err) }, { cause: err });
}

// The tail is the CLI's diagnosis; the window reads the other fields (#1321)
const bootFailed = (home: string, end: BootEnd): DaemonBootError => new DaemonBootError(`Agent Hive não subiu (veja ${logPath(home)})\n${logTail(logPath(home))}`, end);

function spawnedDaemon(home: string, locale?: string): ChildProcess {
  try {
    return spawnDaemon(home, locale);
  } catch (err) {
    throw notSpawned(err);
  }
}

// hive.port is polled, not a port chosen here: the daemon binds its last port or one the OS picks and records it after the bind (#466)
async function startDaemon(home: string, locale?: string): Promise<StartedDaemon> {
  const child = spawnedDaemon(home, locale);
  let exited = false;
  let spawnError: DaemonBootError | undefined;
  child.once('error', (err) => { spawnError = notSpawned(err, child.pid); exited = true; });
  child.once('exit', () => { exited = true; });
  child.unref();
  const gone = (): boolean => exited && !rivalHolds(home, child.pid);
  const daemon = await pollFor(() => ourDaemon(home), gone);
  if (daemon !== undefined) return exited ? daemon : { ...daemon, pid: child.pid }; // exited: the rival's daemon answered, not the one started here
  if (spawnError !== undefined) throw spawnError;
  if (gone()) throw bootFailed(home, { outcome: 'exited', pid: child.pid, failure: takeBootError(home, child.pid) });
  // 30 s passed and a daemon is left running, this child or the rival that took the lock: it may still come up, and the next try waits for it.
  // A rival older than rivalHolds' age limit (#479) ends above instead, as "already running"
  throw bootFailed(home, { outcome: 'timeout', pid: child.pid, pending: exited ? readLockPid(home) : child.pid });
}

// A daemon an earlier start gave up on that is still opening (#1321): a second one would only lose the lock to it. Its pid is `pending`, never
// `pid`, which names a child of this call
async function awaitPending(home: string, pending: number): Promise<StartedDaemon> {
  const gone = (): boolean => !pidExists(pending);
  const daemon = await pollFor(() => ourDaemon(home), gone);
  if (daemon !== undefined) return daemon;
  if (gone()) throw bootFailed(home, { outcome: 'exited', failure: takeBootError(home, pending) });
  throw bootFailed(home, { outcome: 'timeout', pending });
}

/** The daemon of `home` on the port hive.port names: found (no pid) or started (with its pid) (#466). Nothing of ours there, whether the
 *  port is refused, foreign or another home's, starts one. `locale` is the viewer's (#242) and reaches only a daemon started here; one
 *  already running keeps the language it booted with. `pending` is the pid a DaemonBootError left to wait for (#1321): while it lives,
 *  nothing is started. Rejects with a DaemonBootError. */
export async function ensureDaemon(home: string, locale?: string, pending?: number): Promise<StartedDaemon> {
  const daemon = await ourDaemon(home);
  if (daemon !== undefined) return daemon;
  return pending !== undefined && pidExists(pending) ? awaitPending(home, pending) : startDaemon(home, locale);
}

// GET /ptys on our daemon (#193, #192, #570): the answer's status and its JSON object ({} when not ok or not an object); undefined when nothing
// of ours runs (#466)
async function getPtys(home: string): Promise<{ status: number; body: Record<string, unknown> } | undefined> {
  const daemon = await ourDaemon(home);
  if (daemon === undefined) return undefined;
  const res = await fetch(`http://127.0.0.1:${daemon.port}/ptys`, { headers: secretHeaders(daemon.secret), signal: AbortSignal.timeout(STOP_TIMEOUT_MS), redirect: 'error' });
  const body: unknown = res.ok ? await res.json().catch(() => undefined) : undefined;
  return { status: res.status, body: typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {} };
}

const unanswered = (status: number): Error => new Error(`o Hive não informou as execuções e os terminais: HTTP ${status}`);

/** What a stop would kill or interrupt (#193, #1201): nothing when nothing of ours runs, 'unknown' when ours answers with no list, so the
 * viewer still asks. Every text is an issue's, a stage's or an experiment's, bound for an OS dialog: cleaned as the menu's lines are. */
export async function workToStop(home: string): Promise<OpenWork | 'unknown'> {
  const answer = await getPtys(home);
  if (!answer) return NO_OPEN_WORK;
  if (answer.status !== HTTP_OK) throw unanswered(answer.status); // no answer, no stop: Quit shows this instead of stopping a daemon it could not ask
  const { stops } = answer.body;
  if (!isOpenWork(stops)) return 'unknown';
  const itemOf = ({ kind, name }: OpenWorkItem): OpenWorkItem => (name === undefined ? { kind } : { kind, name: clean(name) });
  return { groups: stops.groups.map(({ title, items }) => ({ title: clean(title), items: items.map(itemOf) })), experiments: stops.experiments.map(clean) };
}

/** The menu bar's lines (#192, #570), in worker order, terminals last. [] when nothing is running. */
export async function livePtys(home: string): Promise<LivePty[]> {
  const answer = await getPtys(home);
  if (!answer) return [];
  const { ptys } = answer.body;
  // a daemon from before #570, or a line of another shape: the caller logs it and shows no line
  if (!Array.isArray(ptys) || !ptys.every(isLivePty)) throw unanswered(answer.status);
  // the label is an issue title shown in the OS menu: format characters (bidi overrides, zero-width) could disguise the line
  return ptys.map((p) => ({ ...p, label: p.label.replace(FORMAT_CHARS, '') }));
}

const LIVE_STATUSES: readonly unknown[] = ['working', 'waiting', 'approval', 'backoff', 'terminal'] satisfies LivePty['status'][];

function isLivePty(value: unknown): value is LivePty {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  // no taskId: a workspace's terminal (#292) or local session (#587)
  return typeof p.id === 'string' && (p.taskId === undefined || typeof p.taskId === 'string') && typeof p.label === 'string' && LIVE_STATUSES.includes(p.status);
}

/** POST /stop on our daemon, then wait until its port refuses (#466, #970): while it still answers, whatever it answers, it is not stopped.
 *  False when nothing of ours was running. */
export async function stopDaemon(home: string): Promise<boolean> {
  const daemon = await ourDaemon(home);
  if (daemon === undefined) return false;
  const res = await fetch(`http://127.0.0.1:${daemon.port}/stop`, {
    method: 'POST', headers: secretHeaders(daemon.secret, { [UI_HEADER]: '1' }), signal: AbortSignal.timeout(STOP_TIMEOUT_MS), redirect: 'error',
  });
  if (!res.ok) throw new Error(`Agent Hive recusou o stop: HTTP ${res.status}`); // a daemon without onStop (an older build)
  // Not ours is not enough (#970): a probe slower than PROBE_TIMEOUT_MS reads foreign while the port is still bound, and the next
  // ensureDaemon then found it taken. Only a refused connection is a closed port. Polled with the address it stopped: run.ts removes
  // hive.secret only once the port is closed.
  const gone = await pollFor(async () => ((await probe(daemon.port, daemon.secret)).status === 'free' ? true : undefined));
  if (!gone) throw new Error('Agent Hive não parou em 30 s (pid no log)');
  return true;
}

/** The menu bar's writes (#196): POST on the port hive.port names, as the main window does. Who answers is checked first: a stale hive.port
 *  now held by another home's Hive must not get the x-hive-ui POST (#466). No port rejects with `Agent Hive não está em execução`; a refusal
 *  rejects with the daemon's own error text, or with `refusal` and the status when it sent none. */
async function postToDaemon(home: string, path: string, body: unknown, refusal: string): Promise<void> {
  const daemon = await ourDaemon(home);
  if (daemon === undefined) throw new Error(NOT_RUNNING);
  const res = await fetch(`http://127.0.0.1:${daemon.port}${path}`, {
    method: 'POST',
    headers: secretHeaders(daemon.secret, { [UI_HEADER]: '1', 'content-type': 'application/json' }),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(STOP_TIMEOUT_MS),
    redirect: 'error',
  });
  if (res.ok) return;
  const answer: unknown = await res.json().catch(() => undefined);
  const error = typeof answer === 'object' && answer !== null ? (answer as { error?: unknown }).error : undefined;
  throw new Error(typeof error === 'string' ? clean(error) : `${refusal}: HTTP ${res.status}`);
}

/** The menu bar's signal radios (#196). */
export const setSignal = (home: string, signal: Signal): Promise<void> => postToDaemon(home, '/signal', { signal }, 'Agent Hive recusou o sinal');


/** Why the daemon that last booted into this log is gone (#194): the message of the last ERROR line after the last boot line (the whole
 *  text when there is none), for an OS menu line. undefined when there is none, or when the stop was requested. An update's line is never
 *  the reason (#1321). */
// ponytail: a daemon killed by a signal, or one that died without logging an ERROR (run.ts's fatal boot error is a plain stderr line),
// shows the last runtime error or none. A crash marker written by run.ts would close that gap if it matters.
// hive.boot-error (#1321) closes it for a start the viewer waited for.
export function lastLogError(log: string): string | undefined {
  const lines = log.split('\n').filter((line) => !isUpdateLine(line));
  const run = lines.slice(lines.map((line) => line.includes(BOOT_MARK)).lastIndexOf(true) + 1); // -1 + 1: the whole text
  if (run.some((line) => line.includes(STOP_MARK))) return undefined;
  const message = run.map((line) => ERROR_LINE.exec(line)?.[1]).filter((m): m is string => m !== undefined).at(-1);
  return message === undefined ? undefined : clean(message);
}

/** This home's hive.log; '' when it is missing or unreadable. */
export function readHiveLog(home: string): string {
  try {
    return readFileSync(logPath(home), 'utf8');
  } catch {
    return '';
  }
}

/** The menu bar's status line (#194). Never rejects: a fetch that fails once the probe found our Hive is `blocked`, with its message. */
export async function daemonStatus(home: string): Promise<DaemonStatus> {
  try {
    const daemon = await ourDaemon(home);
    if (daemon === undefined) return { state: 'stopped', reason: lastLogError(readHiveLog(home)) };
    const res = await fetch(settingsUrl(daemon.port), { headers: secretHeaders(daemon.secret), signal: AbortSignal.timeout(STOP_TIMEOUT_MS), redirect: 'error' });
    const body: unknown = await res.json().catch(() => undefined);
    const { configured, error } = (typeof body === 'object' && body !== null ? body : {}) as { configured?: unknown; error?: unknown };
    if (configured === true) return { state: 'running' };
    // setup mode: setupFallback.error says why the saved config did not boot; none when there is simply no file
    return { state: 'setup', reason: typeof error === 'string' ? clean(error) : undefined };
  } catch (err) {
    return { state: 'blocked', reason: clean((err as Error).message) };
  }
}
