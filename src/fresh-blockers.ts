// #1256: the reducer's side of the live read before a start. A source whose blockers can be stale between full passes (READS_BEFORE_START)
// has its task read right before the fill starts it; the read's answer stamps the task. Pure: every function returns new objects.
import { taskId } from './tasks.js';
import type { State, Task } from './types.js';

/** How long a start read counts: long enough for its own blockersRead fill to land, short enough that a start never trusts an earlier cycle's read. */
export const FRESH_READ_MS = 10_000;

/** The source to read `task` from before the fill starts it, or undefined when it may start on what is stored: a source not read before a
 * start, a task created in the Hive, or a read FRESH_READ_MS old or less. An unparsable stamp reads as no read. */
export function startReadSource(state: Pick<State, 'readBeforeStart'>, task: Task, now: number): string | undefined {
  const source = task.item.source;
  if (task.created || source === undefined || !(state.readBeforeStart ?? []).includes(source)) return undefined;
  const readAt = Date.parse(task.blockersReadAt ?? '');
  return now - readAt <= FRESH_READ_MS ? undefined : source; // NaN fails the <=, so a missing stamp needs a read
}

/** The task of `source` with id `itemId` stamped as read at `at`; the same state when no such task exists. */
export function stampRead(state: State, source: string, itemId: string, at: string): State {
  const found = state.tasks.find((c) => taskId(c) === itemId && c.item.source === source);
  if (found === undefined) return state;
  return { ...state, tasks: state.tasks.map((c) => (c === found ? { ...c, blockersReadAt: at } : c)) };
}
