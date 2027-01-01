import { Worker } from 'node:worker_threads';
import { HIVE_DIR } from '../hooks-settings.js';
import type { Logger } from '../log.js';
import type { MachineFor } from '../machine.js';
import { LOCAL_MACHINE, type Workspace } from '../types.js';
import { WORKTREES_DIR } from '../worktree.js';
import type { VersionedMachine } from '../wsl/distro-status.js';
import { codeOf } from './folder-size.js';
import type { FolderReading, WorktreesSize } from './types.js';

const MS_PER_MINUTE = 60_000;
const INTERVAL_MS = 10 * MS_PER_MINUTE; // from the end of the last measure: 24 s of reading for 592k entries is not for every poll
const FOLDER_LIMIT_MS = 5 * MS_PER_MINUTE; // the cost on Windows and in a distro was never measured: this bounds it
const KB = 1024;
const TIMEOUT = 'timeout';
const NO_ANSWER = 'no_answer';
const NOT_RUNNING = 'not_running';

/** The part of a thread a measure uses; a test hands an emitter. */
export type SizeWorker = Pick<Worker, 'on' | 'unref' | 'terminate'>;
export type StartSizeWorker = (folder: string) => SizeWorker;

/** The real thread, one per folder. run.ts injects it, so no test starts one by booting a Hive. */
export const startSizeWorker: StartSizeWorker = (folder) => new Worker(new URL('./worktrees-worker.js', import.meta.url), { workerData: { folder } });

export interface WorktreesSizeDeps {
  workspaces(): readonly Pick<Workspace, 'name' | 'path' | 'machine'>[];
  machineFor: MachineFor;
  startWorker: StartSizeWorker | undefined; // absent: nothing is measured
  log: Pick<Logger, 'warn'>;
  now(): number;
  limitMs?: number; // FOLDER_LIMIT_MS; a test's is short
}

export interface WorktreesSizer {
  read(): WorktreesSize; // from memory; it starts a measure when one is due, and never waits for it
  stop(): void;
}

interface Place { name: string; folder: string; machine: VersionedMachine; isLocal: boolean }
type Outcome = FolderReading | typeof NOT_RUNNING;
interface Measured { name: string; outcome: Outcome }

// The first event settles it: terminate() makes the thread exit, which then counts for nothing. error is always listened to: a thread's
// error with no listener would end the daemon. unref last: a message listener refs the thread again
function readInThread(start: StartSizeWorker, folder: string, signal: AbortSignal): Promise<FolderReading> {
  return new Promise((resolve) => {
    let worker: SizeWorker;
    try {
      worker = start(folder);
    } catch (err) {
      resolve({ code: codeOf(err) });
      return;
    }
    const onAbort = (): void => {
      resolve({ code: TIMEOUT });
      void worker.terminate(); // not awaited: a thread blocked on a disk that does not answer ends only when the disk does
    };
    const settle = (reading: FolderReading): void => {
      signal.removeEventListener('abort', onAbort);
      resolve(reading);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    worker.on('message', settle);
    worker.on('error', (err: unknown) => settle({ code: codeOf(err) }));
    worker.on('exit', () => settle({ code: NO_ANSWER }));
    worker.unref();
  });
}

const onAbortOf = (signal: AbortSignal): Promise<FolderReading> =>
  new Promise((resolve) => signal.addEventListener('abort', () => resolve({ code: TIMEOUT }), { once: true }));

// du -s prints its total last, so a number means the whole folder was walked: it exits 1 when a file goes away under it, and still prints it
function totalOf(stdout: string, code: number | string): FolderReading {
  const kb = /^(\d+)\s/.exec(stdout)?.[1];
  return kb === undefined ? { code: String(code) } : { size: Number(kb) * KB };
}

// Every call of a distro's machine but isConnected() starts its helper, and the distro with it, when there is no link: so it is asked again
// right before each, in the same tick
async function readOnDistro({ machine, folder }: Place, limitMs: number, signal: AbortSignal): Promise<Outcome> {
  const isConnected = (): boolean => machine.isConnected?.() === true;
  const startedAt = performance.now();
  try {
    if (!isConnected()) return NOT_RUNNING;
    await machine.fs.readdir(folder); // du says "missing" and "shut" with one exit code
    if (!isConnected()) return NOT_RUNNING;
    // -H: a worktrees folder that is itself a link is followed, as the local walk does; no link inside it is
    const timeoutMs = Math.max(1, Math.round(limitMs - (performance.now() - startedAt)));
    const { stdout, code } = await machine.run({ command: 'du', args: ['-skH', folder], cwd: '/', env: { LC_ALL: 'C' }, timeoutMs, signal });
    return totalOf(stdout.toString('utf8'), code);
  } catch (err) {
    const code = codeOf(err);
    return code === 'ENOENT' ? { size: 0 } : { code }; // no worktree was made there yet
  }
}

/** What ends a folder's read before its answer: its own time, or the daemon's close. */
interface Limit { ms: number; closing: AbortSignal }
const limited = ({ ms, closing }: Limit): AbortSignal => AbortSignal.any([closing, AbortSignal.timeout(ms)]);

// One after the other: they are most often on one disk
async function readLocals(start: StartSizeWorker, places: readonly Place[], limit: Limit): Promise<Measured[]> {
  const measured: Measured[] = [];
  for (const { name, folder } of places) {
    if (limit.closing.aborted) break;
    measured.push({ name, outcome: await readInThread(start, folder, limited(limit)) });
  }
  return measured;
}

// The race: a link that hangs answers neither call
async function readDistro(place: Place, limit: Limit): Promise<Measured> {
  const signal = limited(limit);
  return { name: place.name, outcome: await Promise.race([readOnDistro(place, limit.ms, signal), onAbortOf(signal)]) };
}

function answerOf(measured: readonly Measured[], measuredAt: number): WorktreesSize {
  const sizes = measured.flatMap(({ outcome }) => (outcome !== NOT_RUNNING && 'size' in outcome ? [outcome.size] : []));
  return {
    size: sizes.length === 0 ? undefined : sizes.reduce((sum, size) => sum + size, 0),
    measuredAt,
    unread: measured.filter(({ outcome }) => outcome !== NOT_RUNNING && 'code' in outcome).map(({ name }) => name),
    notRunning: measured.filter(({ outcome }) => outcome === NOT_RUNNING).map(({ name }) => name),
  };
}

/** The size of every workspace's worktrees folder (#982), in this process's memory only: measured off this thread, when asked, and seldom. */
export function createWorktreesSize({ workspaces, machineFor, startWorker, log, now, limitMs = FOLDER_LIMIT_MS }: WorktreesSizeDeps): WorktreesSizer {
  const closing = new AbortController();
  const limit: Limit = { ms: limitMs, closing: closing.signal };
  let answer: WorktreesSize = { unread: [], notRunning: [] };
  let endedAt: number | undefined; // of the last measure, also one that failed whole
  let isMeasuring = false;

  const placeOf = (workspace: Pick<Workspace, 'name' | 'path' | 'machine'>): Place => {
    const machine: VersionedMachine = machineFor(workspace);
    return { name: workspace.name, machine, isLocal: workspace.machine === LOCAL_MACHINE, folder: machine.paths.join(workspace.path, HIVE_DIR, WORKTREES_DIR) };
  };
  const measure = async (start: StartSizeWorker, places: readonly Place[]): Promise<void> => {
    const [locals, distros] = await Promise.all([
      readLocals(start, places.filter(({ isLocal }) => isLocal), limit),
      Promise.all(places.filter(({ isLocal }) => !isLocal).map((place) => readDistro(place, limit))),
    ]);
    if (closing.signal.aborted) return;
    const measured = [...locals, ...distros];
    answer = answerOf(measured, now());
    for (const { name, outcome } of measured) {
      if (outcome !== NOT_RUNNING && 'code' in outcome) log.warn(`health: the worktrees of ${name} could not be measured: ${outcome.code}`);
    }
  };
  const isDue = (): boolean => !isMeasuring && !closing.signal.aborted && (endedAt === undefined || now() - endedAt >= INTERVAL_MS);

  return {
    read: () => {
      const found = startWorker === undefined || !isDue() ? [] : workspaces();
      if (startWorker !== undefined && found.length > 0) {
        isMeasuring = true;
        measure(startWorker, found.map(placeOf))
          .catch((err: unknown) => log.warn(`health: the worktrees could not be measured: ${codeOf(err)}`))
          .finally(() => {
            isMeasuring = false;
            endedAt = now();
          });
      }
      return answer;
    },
    stop: () => closing.abort(),
  };
}
