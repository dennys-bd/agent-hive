import express, { type Express, type Request, type Response } from 'express';
import type { CommandSemaphores } from './command-semaphores.js';
import { refuse } from './server-tasks.js';
import { formArgs } from './server-terminals.js';
import type { State } from './types.js';

// The Command Semaphores' routes (#798): the shim's acquire and release under /hooks/, behind the secret and x-hive-pty as every hook (server.ts'
// gate), and the UI's run now under /api/, behind the UI header too. The answers to the shim are plain lines, which a POSIX read splits.

const HTTP_BAD_REQUEST = 400;
const HTTP_NO_CONTENT = 204;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
export const NOT_IN_LINE_CODE = 'not_in_line'; // node 4 words it
const NOT_IN_LINE_MESSAGE = 'no place in line on that semaphore';
const BAD_ACQUIRE_MESSAGE = 'acquire takes a form: arg once per argv word (1 to 256, each up to 4096 chars), pid (a positive integer), now=true optionally';
const PID_TEXT = /^[1-9][0-9]*$/; // decimal digits only, so Number never reads 0x1f, 1e3 or ' 1'
const ACQUIRE_FORM_LIMIT = '2mb'; // what express.json took for #798's body: an argv at its bounds fits
const BAD_RELEASE_MESSAGE = 'release takes { semaphore: string }';
const FROM_PTY_MESSAGE = 'run now is the UI\'s';
const BAD_RUN_NOW_MESSAGE = 'run now takes { ptyId: string }';

export const ARGV_ITEMS_MAX = 256;
export const ARGV_ITEM_CHARS_MAX = 4096;
export const PID_MAX = 2 ** 31 - 1; // a pid_t is 32 bits signed

export interface SemaphoreRouteDeps {
  state(): State | undefined; // live.state; undefined in setup mode
  semaphores(): CommandSemaphores | undefined; // created with the first config
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isArgv = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.length <= ARGV_ITEMS_MAX && value.every((a: unknown) => typeof a === 'string' && a.length <= ARGV_ITEM_CHARS_MAX);
// Positive only: process.kill(0 or -n, 0) would probe a whole process group
const isPid = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= PID_MAX;
const plain = (res: Response, answer: string): void => { res.type('text/plain').send(`${answer}\n`); };

/** The activity behind a pty (#798's lookup, F5F62API-2): a Worker's runId, a terminal, or a commands stage's pty; undefined for none. */
export function activityOfPty(state: State, ptyId: string): string | undefined {
  return state.workers.find((w) => w.runId === ptyId)?.activityId
    ?? state.terminals.find((t) => t.terminalId === ptyId)?.activityId
    ?? state.activities.find((a) => a.commands?.ptyId === ptyId)?.id; // a commands stage's worker has no runId (stage-commands.ts)
}

/** The pty behind x-hive-pty (#798, decision 4): an agent's when it is a Worker's runId (a stage run, a session, a session captured in a
 * terminal); a terminal or a commands stage's command waits in place. undefined: unknown, which runs. */
export function ptyOf(state: State, ptyId: string): { isAgent: boolean; workspace: string } | undefined {
  const activityId = activityOfPty(state, ptyId);
  const workspace = state.activities.find((a) => a.id === activityId)?.workspace;
  return workspace === undefined ? undefined : { isAgent: state.workers.some((w) => w.runId === ptyId), workspace };
}

// #800: the shim's form (sh cannot JSON-escape an arg; curl url-encodes each value whole, #932); the bounds are #798's
function acquireBody(raw: unknown): { argv: string[]; pid: number; now?: true } | undefined {
  if (!isRecord(raw)) return undefined;
  const argv = formArgs(raw.arg);
  const pid = typeof raw.pid === 'string' && PID_TEXT.test(raw.pid) ? Number(raw.pid) : undefined;
  if (!isArgv(argv) || !isPid(pid) || (raw.now !== undefined && raw.now !== 'true')) return undefined;
  return { argv, pid, ...(raw.now === 'true' ? { now: true as const } : {}) };
}

// Decision 21: a bad body is a 400 and the shim runs the binary; no Hive, no pty or an unknown one answers run
function registerAcquire(app: Express, deps: SemaphoreRouteDeps): void {
  app.post('/hooks/semaphores/acquire', express.urlencoded({ extended: false, limit: ACQUIRE_FORM_LIMIT }), (req: Request, res: Response) => {
    const body = acquireBody(req.body);
    if (body === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: BAD_ACQUIRE_MESSAGE });
    const ptyId = req.header('x-hive-pty');
    const state = deps.state();
    const semaphores = deps.semaphores();
    const pty = ptyId === undefined || state === undefined ? undefined : ptyOf(state, ptyId);
    if (ptyId === undefined || pty === undefined || semaphores === undefined) return plain(res, 'run');
    plain(res, semaphores.acquire({ ptyId, ...pty, ...body }));
  });
}

function registerRelease(app: Express, deps: SemaphoreRouteDeps): void {
  app.post('/hooks/semaphores/release', (req: Request, res: Response) => {
    const semaphore = isRecord(req.body) && typeof req.body.semaphore === 'string' ? req.body.semaphore : undefined;
    if (semaphore === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: BAD_RELEASE_MESSAGE });
    const ptyId = req.header('x-hive-pty');
    if (ptyId !== undefined) deps.semaphores()?.release(ptyId, semaphore);
    res.status(HTTP_NO_CONTENT).end();
  });
}

// Decision 17: the card's action (node 4); a pty with no place there is a 409
function registerRunNow(app: Express, deps: SemaphoreRouteDeps): void {
  app.post('/api/semaphores/:name/run-now', (req: Request, res: Response) => {
    // Only stops a careless agent's own curl: the semaphore is cooperative, a pty can forge or drop the header (the decomposition's root design)
    if (req.header('x-hive-pty') !== undefined) return refuse(res, { status: HTTP_FORBIDDEN, message: FROM_PTY_MESSAGE });
    const ptyId = isRecord(req.body) && typeof req.body.ptyId === 'string' && req.body.ptyId !== '' ? req.body.ptyId : undefined;
    if (ptyId === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: BAD_RUN_NOW_MESSAGE });
    if (deps.semaphores()?.runNow(String(req.params.name), ptyId) !== true) return refuse(res, { status: HTTP_CONFLICT, message: NOT_IN_LINE_MESSAGE, code: NOT_IN_LINE_CODE });
    res.json({ ok: true });
  });
}

/** The Command Semaphores' three routes (#798). */
export function registerSemaphoreRoutes(app: Express, deps: SemaphoreRouteDeps): void {
  registerAcquire(app, deps);
  registerRelease(app, deps);
  registerRunNow(app, deps);
}
