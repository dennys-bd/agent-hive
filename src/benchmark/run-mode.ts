// A benchmark run's own Hive (#475, api.benchmark.run-hive). A daemon booted on a run home (one holding benchmark.json) serves
// GET /benchmark-run and records the viewer's writes and first terminal input as interventions in <home>/interventions.json. Frozen, it
// refuses them and starts no run. hive.ts reads the marker before createServer.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Express, NextFunction, Request, Response } from 'express';
import { createJsonStore } from '../json-store.js';
import type { Logger } from '../log.js';
import { withoutLeaving } from '../reducer-kit.js';
import { SECRET_HEADER } from '../secret.js';
import { HOOKS_PREFIX, WRITE_METHODS } from '../server-facts.js';
import { isJsonObject } from '../state-guards.js';
import { UI_ERRORS_PATH } from '../ui-errors.js';
import { BENCH_TOKEN, EXPERIMENT_ID, type Intervention, type State } from '../types.js';
import { INTERVENTIONS_FILE, interventionsOf, RUN_ROUTE } from './metrics.js';
import { MARKER_FILE, type RunMarker } from './run-home.js';

const isText = (value: unknown): value is string => typeof value === 'string';
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const errorCode = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.name : 'error');

// The marker rebuilt field by field, or its first problem
function markerOf(raw: unknown): RunMarker | string {
  if (!isJsonObject(raw)) return 'not an object';
  const { experiment, arm, round, pairs, token, frozen } = raw;
  if (!isJsonObject(experiment) || !isText(experiment.id) || !EXPERIMENT_ID.test(experiment.id) || !isText(experiment.name)) return '"experiment" must be { id, name }';
  if (!isJsonObject(arm) || !isText(arm.letter) || !isText(arm.name)) return '"arm" must be { letter, name }';
  if (!isCount(round) || !isCount(pairs)) return '"round" and "pairs" must be whole numbers';
  if (!isText(token) || !BENCH_TOKEN.test(token)) return '"token" is not a run token';
  if (typeof frozen !== 'boolean') return '"frozen" must be true or false';
  return { experiment: { id: experiment.id, name: experiment.name }, arm: { letter: arm.letter, name: arm.name }, round, pairs, token, frozen };
}

/** The run home's marker; undefined when there is none (a normal Hive). A file that cannot be read or is malformed throws naming the file: a
 *  run home is the main Hive's own, so a broken marker is a bug, not a mode. */
export async function readMarker(home: string): Promise<RunMarker | undefined> {
  let text: string;
  try {
    text = await readFile(join(home, MARKER_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`${MARKER_FILE}: unreadable (${errorCode(err)})`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${MARKER_FILE}: does not parse`);
  }
  const marker = markerOf(raw);
  if (typeof marker === 'string') throw new Error(`${MARKER_FILE}: ${marker}`);
  return marker;
}

/** The open route's frozen flip: a temp file and a rename, so a daemon never boots on half a marker. 0600, as prepareRun wrote it. */
export async function writeMarker(home: string, marker: RunMarker): Promise<void> {
  const path = join(home, MARKER_FILE);
  await writeFile(`${path}.tmp`, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

/** The marker flipped to frozen before a daemon boots on an ended run (#475, #1110): the run branch must not change after its evaluation,
 *  and a frozen daemon starts no worker. A home with no marker is not a run's: it throws. */
export async function freezeMarker(home: string): Promise<void> {
  const marker = await readMarker(home);
  if (marker === undefined) throw new Error(`${MARKER_FILE} is missing`);
  await writeMarker(home, { ...marker, frozen: true });
}

export const TERMINAL_INPUT = 'terminal input';
const STORE_KEY = 'interventions'; // one file per home: the key only names the store's queue

export interface InterventionRecorder {
  record(action: string, detail: string): Promise<void>;
  recordInput(ptyId: string, detail: string): Promise<void>; // once per pty
  list(): Promise<Intervention[]>;
}

/** <home>/interventions.json, written whole (temp file and rename, 0600) one write at a time: the main Hive reads it, and a crash mid-write
 *  must not leave half an array. A file that is not a list is never overwritten. A failed write is logged by its code, never with what the
 *  user did, and never rejects: the request or the keystroke that caused it has already been answered. */
export function createRecorder(home: string, now: () => Date, log: (line: string) => void): InterventionRecorder {
  const store = createJsonStore<Intervention[]>({
    pathOf: () => join(home, INTERVENTIONS_FILE), empty: [], isLive: () => true, private: true,
    parse: (raw) => {
      if (!Array.isArray(raw)) throw new Error('not a list');
      return interventionsOf(raw);
    },
  });
  const typed = new Set<string>(); // the ptys whose input this daemon already recorded: one row per session, not per keystroke
  const append = (action: string, detail: string): Promise<void> => {
    const added: Intervention = { at: now().toISOString(), action, detail, by: 'user' };
    return store.update(STORE_KEY, (list) => [...list, added]).then(
      () => undefined,
      (err: unknown) => log(`benchmark run: ${INTERVENTIONS_FILE} not written (${errorCode(err)})`),
    );
  };
  return {
    record: append,
    recordInput: (ptyId, detail) => {
      if (typed.has(ptyId)) return Promise.resolve();
      typed.add(ptyId);
      return append(TERMINAL_INPUT, detail);
    },
    list: () => store.update(STORE_KEY, (list) => list), // queued behind the writes in flight; the same list writes nothing
  };
}

const HTTP_CONFLICT = 409;
const HTTP_ERROR = 400; // a refused request changed nothing
const VIEW_STATE_PREFIX = '/view-state/';
const REPORT_PATH = '/report'; // #736: POST /report reads the report's attachments; its body only carries the toast's text, so it is no act

/** home (#469): the daemon's own home, which the run window's footer names as its isolated home. */
export interface RunMode { marker: RunMarker; recorder: InterventionRecorder; home: string }

// What the user did in the run's window. The viewer's page authenticates with its HttpOnly cookie and cannot send x-hive-secret, which a
// worker, the CLI, the menu bar and the main Hive always send. The view state is the window's layout, the hooks are the workers', POST
// /report is a read (#736) and POST /ui-errors logs a toast the page showed, so none is the user's act
const isViewerWrite = (req: Request): boolean =>
  WRITE_METHODS.includes(req.method) && req.header(SECRET_HEADER) === undefined && !req.path.startsWith(HOOKS_PREFIX)
  && !req.path.startsWith(VIEW_STATE_PREFIX) && req.path !== REPORT_PATH && req.path !== UI_ERRORS_PATH;

/** Mounted right after server.ts's secret gate, before the body parser: GET /benchmark-run (2.9's shell and the main Hive's watcher), and
 *  each viewer write refused when frozen (the run branch must not change after its evaluation) or recorded once it answered below 400. */
export function registerRunMode(app: Express, mode: RunMode): void {
  app.get(RUN_ROUTE, async (_req: Request, res: Response) => {
    res.json({ marker: mode.marker, interventions: await mode.recorder.list(), home: mode.home });
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isViewerWrite(req)) return next();
    if (mode.marker.frozen) return void res.status(HTTP_CONFLICT).json({ error: 'frozen' });
    const detail = req.path; // the concrete path without the query; never the body, which can carry the user's own text
    res.on('finish', () => {
      if (res.statusCode >= HTTP_ERROR) return;
      // The matched route's pattern, read on finish as httpRecords reads it; a write that matched no route never answers below 400
      const route: unknown = req.route?.path;
      void mode.recorder.record(`${req.method} ${typeof route === 'string' ? route : detail}`, detail);
    });
    next();
  });
}

/** The pty socket's onViewerInput (#475). Frozen, the input is dropped. Otherwise a pty's first input is recorded under detailOf(ptyId): the
 *  task the worker runs, or the pty id for a plain terminal. */
export function viewerInput(mode: RunMode, detailOf: (ptyId: string) => string): (ptyId: string) => boolean {
  return (ptyId) => {
    if (mode.marker.frozen) return false;
    void mode.recorder.recordInput(ptyId, detailOf(ptyId));
    return true;
  };
}

/** A frozen run's booted state (#475): no worker and a cap of 0, as setMax(0) leaves it. The fill starts a run in any free worker and never
 *  reads maxConcurrent itself, so the workers state.json kept must go too; so does an end in flight, which the boot would resume (#1429). */
export const frozenState = (state: State): State => ({ ...state, maxConcurrent: 0, workers: [], tasks: state.tasks.map(withoutLeaving) });

/** The run mode of a home, read before createServer: none without benchmark.json, a boot error naming the file for a broken one. */
export async function readRunMode(home: string, log: Pick<Logger, 'error'>): Promise<RunMode | undefined> {
  let marker: RunMarker | undefined;
  try {
    marker = await readMarker(home);
  } catch (err) {
    log.error(`benchmark: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
  return marker === undefined ? undefined : { marker, recorder: createRecorder(home, () => new Date(), (line) => log.error(line)), home };
}
