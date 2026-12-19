import { cleanName, cleanText } from './ci-checks.js';
import { prNumber } from './pull-requests.js';
import type { CiCheck } from './types.js';

// What a failed CI's output is made of (#834), whichever host its logs come from (#790): a block per failed check, its header and its log's tail.

export const LOG_LINES = 80; // the tail of each failed job's log the output keeps

/** One failed check's part of the output. */
export interface LogBlock { header: string; body: string }

/** An error's first line, as a block and a log line show it. */
export const firstLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0] ?? '';

/** A failed check's header: its name, its PR, its page when its host gave one. */
export const headerOf = (check: CiCheck): string => cleanName(`${check.name} · #${prNumber(check.pr)}${check.url === undefined ? '' : ` · ${check.url}`}`);

/** A log's lines, cleaned, with the empty ones gone. */
export const linesOf = (log: string): string[] => cleanText(log).split('\n').filter((line) => line !== '');

/** The body of a block whose log cannot be read. */
export const unavailable = (err: unknown): string => `log unavailable: ${firstLine(err)}`;

/** A block whose body is `read`'s, or why there is none: a log that cannot be read never costs the others. */
export async function logBlock(header: string, read: () => Promise<string>): Promise<LogBlock> {
  try {
    return { header, body: await read() };
  } catch (err) {
    return { header, body: unavailable(err) };
  }
}
