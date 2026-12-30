import { DESIGN_KEY, DONE_KEY, PR_KEY, type Recorded, type RecordedValue } from './decomposition.js';
import type { Logger } from './log.js';
import type { HiveEvent } from './types.js';

// hive.log's lines of a decomposition's write (#1352): the goal's shown id and numbers, never a title, a link, a path or a host's words.

const SHOWN_MAX = 50; // a tree may hold hundreds of nodes, and a line is read by a person
const MS_PER_SECOND = 1000;
const NOT_CREATED: ReadonlySet<string> = new Set([DESIGN_KEY, DONE_KEY, PR_KEY]);

export interface NotedWrite {
  /** The routes' dispatch, which also counts this press's steps: a closed goal leaves State, so they cannot be read from it at the end. */
  dispatch(event: HiveEvent): Promise<unknown>;
  /** The write's last line, by the answer it gave. */
  ended(status: number, code?: string): void;
}

function createdWords(steps: ReadonlyMap<string, RecordedValue>): string {
  const created = [...steps].filter(([id]) => !NOT_CREATED.has(id)).map(([, value]) => String(value));
  const left = created.length - SHOWN_MAX;
  const list = `${created.slice(0, SHOWN_MAX).join(', ')}${left > 0 ? ` and ${left} more` : ''}`;
  const pr = steps.get(PR_KEY);
  return `created ${created.length}${created.length > 0 ? `: ${list}` : ''}${pr === undefined ? '' : `, PR #${pr}`}`;
}

/** Logs the write's start and gives what to write with and how to end it. `recorded`: the steps earlier presses left. */
export function noteWrite(log: Pick<Logger, 'info' | 'warn'>, dispatch: NotedWrite['dispatch'], { id, target, recorded }: { id: string; target: string; recorded: Recorded }, now: () => number = Date.now): NotedWrite {
  const started = now();
  const before = Object.keys(recorded).length;
  const steps = new Map<string, RecordedValue>();
  const say = (words: string): string => `decomposition #${id}: ${words}`;
  log.info(say(`write to ${target} started, steps recorded: ${before}`));
  return {
    dispatch: async (event) => {
      const effects = await dispatch(event);
      if (event.type === 'decompositionIssue') steps.set(event.id, event.value);
      return effects;
    },
    ended: (status, code) => {
      // done recorded: the tree is written, whatever became of the merge after it, which the merger logs itself
      if (steps.has(DONE_KEY)) return log.info(say(`write ended in ${((now() - started) / MS_PER_SECOND).toFixed(1)} s, ${createdWords(steps)}`));
      log.warn(say(`write stopped with ${status}${code === undefined ? '' : ` (${code})`}, steps recorded: ${before + steps.size}`));
    },
  };
}
