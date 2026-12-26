// #955: `claude setup-token` in a pty of the daemon's own, never the pty host's, whose scrollback ring would keep the token, and the parse of
// what it prints. One add at a time; its screen lives in memory only, for the parse, and goes when the add ends.
import type { ClaudeCredential } from './credentials.js';
import type { Logger } from './log.js';
import type { Pty, SpawnPty } from './pty-host.js';
import { plainScreen } from './screen-text.js';
import { CLAUDE_ACCOUNT_NAME_MAX, type ClaudeAccountError, type ClaudeAddStatus, LOCAL_MACHINE, type MachineId } from './types.js';

export const SETUP_TOKEN_COLS = 512; // the 108-character token never wraps: at 80 columns the stripped line breaks glued the next line onto it
export const SETUP_TOKEN_ROWS = 50;
export const ADD_TIMEOUT_MS = 10 * 60 * 1000; // a forgotten add never holds a pty until the daemon restarts
export const CURSOR_ANSWER = '\x1b[1;1R';
const CURSOR_QUERY = '\x1b[6n'; // the CLI's renderer waits for its answer before drawing (spike appendix A)
const SCREEN_CHARS = 64 * 1024;
const RESERVED_NAME = 'add'; // DELETE /settings/accounts/claude/add is the cancel: an account by that name could never be removed
export const SETUP_TOKEN_ARGS: readonly string[] = ['setup-token'];
export const LINK_POLL_MS = 500; // how often a distro is asked for the link its claude handed to BROWSER (#1335)

// At least 80 characters and a boundary after it: a run that touches the end of the buffer may still be arriving in the next chunk
const TOKEN = /sk-ant-oat01-[\w-]{67,}(?=[^\w-])/;
const URL_RUN = /https:\/\/\S+(?=\s)/;

export const tokenFrom = (screen: string): string | undefined => TOKEN.exec(screen)?.[0];
/** The sign-in link #965 shows whether or not the CLI could open a browser. */
export const urlFrom = (screen: string): string | undefined => URL_RUN.exec(screen)?.[0];
// A token or key the daemon itself was started with would outrank the browser sign-in the add is for
const INHERITED_AUTH = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'];
/** The env `claude setup-token` runs with: `env` without the Claude credentials it may carry. */
export const setupTokenEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !INHERITED_AUTH.includes(key)));
export const trimmedName = (raw: unknown): string => (typeof raw === 'string' ? raw.trim() : '');

/** Why `raw` cannot name a new account; a body whose name is no string reads as empty. Compared without regard to case. */
export function nameRefusal(raw: unknown, names: readonly string[]): ClaudeAccountError | undefined {
  const name = trimmedName(raw);
  if (name === '') return 'name-empty';
  if ([...name].length > CLAUDE_ACCOUNT_NAME_MAX) return 'name-too-long';
  const folded = name.toLowerCase();
  return folded === RESERVED_NAME || names.some((stored) => stored.toLowerCase() === folded) ? 'name-taken' : undefined;
}

/** Where one `claude setup-token` runs (#1335): this computer, or a distro (src/wsl/distro-login.ts). */
export interface ClaudeLoginPlace {
  machine: MachineId; // for the log
  prepare(): Promise<void>;
  spawn(): Pty; // synchronous, so the add listens in the same turn
  link?(): Promise<string | undefined>; // the link the CLI handed to BROWSER, undefined until it did. Absent: read off the screen
  clear(): Promise<void>; // what prepare made goes; never rejects
}

export interface LocalClaudeDeps {
  spawnPty: SpawnPty; // the daemon's node-pty, never the pty host
  command: () => string; // agentCommand's: the word a worker's claude starts with, read at each start (#1337): it may be installed since the boot
  env: () => NodeJS.ProcessEnv;
  cwd: string;
}

/** This computer: the CLI opens the browser itself, and nothing is written. */
export const localClaudePlace = ({ spawnPty, command, env, cwd }: LocalClaudeDeps): ClaudeLoginPlace => ({
  machine: LOCAL_MACHINE,
  prepare: async () => undefined,
  spawn: () => spawnPty(command(), [...SETUP_TOKEN_ARGS], { cwd, env: env(), cols: SETUP_TOKEN_COLS, rows: SETUP_TOKEN_ROWS }),
  clear: async () => undefined,
});

export interface ClaudeAddDeps {
  place: () => Promise<ClaudeLoginPlace | undefined>; // asked at each start; undefined: no ready machine has claude
  save: (name: string, cred: ClaudeCredential) => Promise<void>;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
}

export interface ClaudeAdd {
  start(name: string): ClaudeAddStatus | undefined; // undefined: an add is pending already, and goes on
  status(): ClaudeAddStatus;
  cancel(): void; // nothing pending: no change
  close(): void; // the daemon's close: a pending pty is killed
}

type Ended = Extract<ClaudeAddStatus, { state: 'connected' | 'failed' | 'cancelled' }>;
type FailReason = Extract<ClaudeAddStatus, { state: 'failed' }>['reason'];

// One add's process state. isEnded: captured, cancelled, timed out or exited, so a late place, chunk, exit or timer changes nothing.
// used: the place from its prepare on, until it is cleared
interface Flow { name: string; pty?: Pty; used?: { place: ClaudeLoginPlace; prepared: Promise<void> }; screen: string; url?: string; timer?: ReturnType<typeof setTimeout>; isEnded: boolean }
// The flow while one runs (or stores its token), else how the last one ended, until the next start
interface AddState { flow?: Flow; ended: ClaudeAddStatus }

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const pendingOf = (f: Flow): ClaudeAddStatus => ({ state: 'pending', name: f.name, ...(f.url === undefined ? {} : { url: f.url }) });

function logEnd(log: ClaudeAddDeps['log'], next: Ended, detail: string): void {
  if (next.state === 'failed') log.warn(`claude account add failed: ${next.name} (${next.reason}${detail})`);
  else log.info(`claude account add ${next.state}: ${next.name}`);
}

// Once per add, and only after prepare settled: an end during it would otherwise remove a folder that is made a moment later
function clear(f: Flow): void {
  const { used } = f;
  if (used === undefined) return;
  f.used = undefined;
  void used.prepared.catch(() => undefined).then(() => used.place.clear());
}

// The one move out of pending, only for the flow that is still the add's: an identity guard, as githubFlow === flow
function finish(s: AddState, f: Flow, next: Ended, log: ClaudeAddDeps['log'], detail = ''): void {
  if (s.flow !== f) return;
  s.flow = undefined; // the screen goes with it
  s.ended = next;
  logEnd(log, next, detail);
  clear(f);
}

// Marked ended before the kill, since a pty may exit inside kill()
function stop(f: Flow, log: ClaudeAddDeps['log']): void {
  f.isEnded = true;
  f.screen = ''; // the token is in it; the pty's listeners keep this flow alive until the pty is collected
  clearTimeout(f.timer);
  try {
    f.pty?.kill();
  } catch (err) {
    log.warn(`claude account add: the pty of ${f.name} not killed: ${errorMessage(err)}`);
  }
}

function fail(s: AddState, deps: ClaudeAddDeps, f: Flow, reason: FailReason, detail = ''): void {
  if (f.isEnded) return;
  stop(f, deps.log);
  finish(s, f, { state: 'failed', name: f.name, reason }, deps.log, detail);
}

function capture(s: AddState, deps: ClaudeAddDeps, f: Flow, token: string): void {
  stop(f, deps.log);
  void deps.save(f.name, { token }).then(
    () => finish(s, f, { state: 'connected', name: f.name }, deps.log),
    (err: unknown) => {
      deps.log.error(`claude account ${f.name} not stored: ${errorMessage(err)}`);
      finish(s, f, { state: 'failed', name: f.name, reason: 'store' }, deps.log);
    },
  );
}

// hasLink: the place answers the link itself. The one on the screen then ends in a code to paste, which the card has no field for (#1335)
function feed(s: AddState, deps: ClaudeAddDeps, f: Flow, chunk: string, hasLink: boolean): void {
  if (f.isEnded) return;
  if (chunk.includes(CURSOR_QUERY)) f.pty?.write(CURSOR_ANSWER); // ponytail: a query split across two chunks goes unanswered; the CLI writes it whole
  // ponytail: counts UTF-16 units and the cut may split an escape at the head; the token is at the tail
  f.screen = (f.screen + chunk).slice(-SCREEN_CHARS);
  const plain = plainScreen(f.screen);
  if (!hasLink) f.url ??= urlFrom(plain);
  const token = tokenFrom(plain);
  if (token !== undefined) capture(s, deps, f, token);
}

async function followLink(f: Flow, link: () => Promise<string | undefined>): Promise<void> {
  while (!f.isEnded && f.url === undefined) {
    f.url = await link();
    if (f.url === undefined) await new Promise((resolve) => { setTimeout(resolve, LINK_POLL_MS); });
  }
}

// The machine, its preparation, then the pty; an end during any of them starts nothing more
async function run(s: AddState, deps: ClaudeAddDeps, f: Flow): Promise<void> {
  const place = await deps.place();
  if (f.isEnded) return;
  if (place === undefined) return fail(s, deps, f, 'missing');
  deps.log.info(`claude account add: ${f.name} on ${place.machine}`);
  const prepared = place.prepare();
  f.used = { place, prepared };
  await prepared;
  if (f.isEnded) return;
  const pty = place.spawn();
  f.pty = pty;
  const { link } = place;
  pty.onData((chunk) => feed(s, deps, f, chunk, link !== undefined));
  pty.onExit(({ exitCode }) => {
    if (f.isEnded) return;
    f.isEnded = true; // no kill: the process is gone
    f.screen = '';
    clearTimeout(f.timer);
    finish(s, f, { state: 'failed', name: f.name, reason: 'exited' }, deps.log, ` ${exitCode}`);
  });
  if (link !== undefined) followLink(f, link).catch((err: unknown) => fail(s, deps, f, 'exited', `, link: ${errorMessage(err)}`));
}

function begin(s: AddState, deps: ClaudeAddDeps, name: string): ClaudeAddStatus {
  deps.log.info(`claude account add started: ${name}`);
  const f: Flow = { name, screen: '', isEnded: false };
  s.flow = f;
  f.timer = setTimeout(() => fail(s, deps, f, 'timeout'), ADD_TIMEOUT_MS); // it bounds the pick too
  run(s, deps, f).catch((err: unknown) => fail(s, deps, f, 'exited', `, spawn: ${errorMessage(err)}`));
  return pendingOf(f);
}

/** The one Claude account add of the daemon (#955). Its state is process state, never persisted: a restart reads idle. */
export function createClaudeAdd(deps: ClaudeAddDeps): ClaudeAdd {
  const s: AddState = { ended: { state: 'idle' } };
  return {
    start: (name) => (s.flow === undefined ? begin(s, deps, name) : undefined),
    status: () => (s.flow === undefined ? s.ended : pendingOf(s.flow)),
    cancel: () => {
      const f = s.flow;
      if (f === undefined || f.isEnded) return; // a captured token is being stored: its end is the store's
      stop(f, deps.log);
      finish(s, f, { state: 'cancelled', name: f.name }, deps.log);
    },
    close: () => {
      const f = s.flow;
      if (f === undefined) return;
      if (!f.isEnded) stop(f, deps.log);
      s.flow = undefined;
      clear(f);
    },
  };
}
