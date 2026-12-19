import { cleanName, cleanText } from './ci-checks.js';
import { prNumber } from './pull-requests.js';
import type { CiCheck } from './types.js';

// What a failed CI's output is made of (#834), whichever host its logs come from (#790): a block per failed check, its header and its log's tail.

export const LOG_LINES = 80; // the tail of each failed job's log the output keeps
export const LINE_MAX = 1_000; // of a log's line: cleaning takes the square of a line's length, so a job could print one that hangs the server (#790)
export const GITLAB_LOGS_MAX = 10; // logs read for one wait, and for one child pipeline: the output is shared between every block

/** One failed check's part of the output. */
export interface LogBlock { header: string; body: string }

/** An error's first line, as a block and a log line show it. */
export const firstLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0] ?? '';

/** A failed check's header: its name, its PR, its page when its host gave one. */
export const headerOf = (check: CiCheck): string => cleanName(`${check.name} · #${prNumber(check.pr)}${check.url === undefined ? '' : ` · ${check.url}`}`);

/** A log's lines, each cut and cleaned, with the empty ones gone; `markers`: what else goes from each, before its control characters do. */
export const linesOf = (log: string, markers?: RegExp): string[] => log.split('\n').map((line) => {
  const cut = line.slice(0, LINE_MAX);
  return cleanText(markers === undefined ? cut : cut.replace(markers, ''));
}).filter((line) => line !== '');

/** What stands for the failed jobs whose logs were not read; `+`: their host has more still. */
export const moreFailed = (rest: number, suffix = '', where = ''): LogBlock => ({ header: cleanName(`${rest}${suffix} more failed jobs${where}`), body: '' });

/** The body of a block whose log cannot be read. */
export const unavailable = (err: unknown): string => `log unavailable: ${cleanName(firstLine(err).slice(0, LINE_MAX))}`;

/** A block whose body is `read`'s, or why there is none: a log that cannot be read never costs the others. */
export async function logBlock(header: string, read: () => Promise<string>): Promise<LogBlock> {
  try {
    return { header, body: await read() };
  } catch (err) {
    return { header, body: unavailable(err) };
  }
}
