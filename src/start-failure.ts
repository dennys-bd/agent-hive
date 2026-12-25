// Why a start failed and what hive.log says about it (#1321). Pure. Daemon.ts imports it, so nothing here imports daemon.ts.
import { MESSAGE_MAX } from './log.js';
import type { Reason } from './reason.js';
import type { FailureCause } from './start-failure-view.js';

const LINES_MAX = 20;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
export const CONTROL_CHARACTERS = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g; // the line separators too: a title could fake a line of the Quit box (#1201)
export const FORMAT_CHARS = /\p{Cf}/gu; // bidi overrides, zero-width: they could disguise a line of the OS menu
// Every update module logs with this prefix; the timestamp and the level are log.ts's, absent on what reached the file through stderr
const UPDATE_LINE = /^(?:\d{4}-\d{2}-\d{2}T\S+ )?(?:[A-Z]+ +)?update: /;
const STAMP = /^\d{4}-\d{2}-\d{2}T\S+ /;
const TAGGED = /^(?:ERROR|WARN|INFO|DEBUG) +(.*)$/;

/** Text from the daemon or its log, bound for an OS menu line or a window. */
export const clean = (text: string): string => text.replace(CONTROL_CHARACTERS, '').replace(FORMAT_CHARS, '');

/** Whether a line of hive.log is about an update: never why the Hive did not start. */
export const isUpdateLine = (line: string): boolean => UPDATE_LINE.test(line);

/** The last lines of hive.log for the window. An error reaches the file twice, by the logger and by stderr: the untagged copy goes; any other
 * untagged line stays, since a crash's stack is the only diagnosis there. */
export function failureLines(text: string): string[] {
  const lines = text.split('\n').filter((line) => !isUpdateLine(line)).map((line) => clean(line).replace(STAMP, '')).filter((line) => line.trim() !== '');
  const logged = new Set(lines.flatMap((line) => TAGGED.exec(line)?.[1] ?? []));
  return lines.filter((line) => TAGGED.test(line) || !logged.has(line.slice(0, MESSAGE_MAX))).slice(-LINES_MAX);
}

// A value may quote the user's file or the OS as it came
const cleanReason = (reason: Reason): Reason => (reason.values === undefined ? reason
  : { ...reason, values: Object.fromEntries(Object.entries(reason.values).map(([name, value]) => [name, typeof value === 'string' ? clean(value) : value])) });

/** How a start ended, as DaemonBootError carries it. */
interface FailedStart { outcome: 'timeout' | 'exited' | 'notSpawned'; failure?: { message: string; reason?: Reason } }

export function causeOf({ outcome, failure }: FailedStart): FailureCause {
  if (outcome === 'timeout') return { kind: 'timeout' };
  if (failure?.reason !== undefined) return { kind: 'reason', reason: cleanReason(failure.reason) };
  return failure === undefined || failure.message === '' ? { kind: 'silent' } : { kind: 'uncoded', message: clean(failure.message) };
}
