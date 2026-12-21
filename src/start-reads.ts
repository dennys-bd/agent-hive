// #1256: the server's live read of a task before its stage run starts, for a source whose blockers can be stale between full passes. The
// fill's reads share a budget per source, since the token's 100 requests a minute also feed the sync round, the full pass and the writes; a
// manual start's read is the user's act and spends none of it. One read per task at a time.
import type { Logger } from './log.js';
import { inBackoff, inRetryWait } from './polling.js';
import { isRateLimited, type ReportRetry } from './source-errors.js';
import type { HiveEvent, Source, State, Task } from './types.js';

export const START_READS_PER_MINUTE = 20;
const WINDOW_MS = 60_000;

export type BlockersRead = Extract<HiveEvent, { type: 'blockersRead' }>;
type Reader = Pick<Source, 'item'>;

export interface StartReadsDeps {
  log: Pick<Logger, 'error'>;
  reportRetry: ReportRetry; // #812: a read the source rate limited puts it in backoff, as every other source read does
  now?: () => number;
}

export interface StartReads {
  /** The fill's read: undefined while a read of that task runs (its answer is on the way); no entry, and no call, past the budget or in backoff. */
  forFill(name: string, source: Reader, task: Task, syncs: State['syncs']): Promise<BlockersRead | undefined>;
  /** A manual start's read: never budgeted; a read of that task already running is awaited, not repeated. */
  forStart(name: string, source: Reader, task: Task): Promise<BlockersRead>;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const keyOf = (name: string, task: Task): string => `${name}:${task.item.itemId}`;

export function createStartReads({ log, reportRetry, now = Date.now }: StartReadsDeps): StartReads {
  let spent: ReadonlyMap<string, readonly number[]> = new Map();
  let inFlight: ReadonlyMap<string, Promise<BlockersRead>> = new Map();
  const unread = (name: string, task: Task): BlockersRead => ({ type: 'blockersRead', source: name, itemId: task.item.itemId });

  // A failed read is not an answer (#568): the start goes on with the stored blockers, the failure in hive.log by the task's id, never its title
  async function read(name: string, source: Reader, task: Task): Promise<BlockersRead> {
    try {
      const answer = await source.item(task.item.itemId, task.item.url);
      return answer.reason === 'listing' ? { ...unread(name, task), entry: answer.entry } : unread(name, task);
    } catch (err) {
      log.error(`start read #${task.item.itemId}: ${errorText(err)}`);
      if (isRateLimited(err)) await reportRetry(name, err.retryAt).catch((e: unknown) => log.error(`source ${name} backoff: ${errorText(e)}`));
      return unread(name, task);
    }
  }

  function once(name: string, source: Reader, task: Task): Promise<BlockersRead> {
    const key = keyOf(name, task);
    const running = inFlight.get(key);
    if (running !== undefined) return running;
    const started = read(name, source, task).finally(() => {
      inFlight = new Map([...inFlight].filter(([k]) => k !== key));
    });
    inFlight = new Map([...inFlight, [key, started]]);
    return started;
  }

  // A sliding minute per source: true, and the read counted, while the source has reads left in it
  function spend(name: string): boolean {
    const at = now();
    const recent = (spent.get(name) ?? []).filter((t) => at - t < WINDOW_MS);
    const allowed = recent.length < START_READS_PER_MINUTE;
    spent = new Map([...spent, [name, allowed ? [...recent, at] : recent]]);
    return allowed;
  }

  return {
    async forFill(name, source, task, syncs) {
      if (inFlight.has(keyOf(name, task))) return undefined;
      const sync = Object.hasOwn(syncs, name) ? syncs[name] : undefined;
      if (inBackoff(sync, now()) || inRetryWait(sync, now()) || !spend(name)) return unread(name, task);
      return once(name, source, task);
    },
    forStart: once,
  };
}
