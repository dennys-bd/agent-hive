// What a monitor's panel says of its activity's command runs (#973), and what the picker's text asks for. Pure: the clock comes in.
import type { CommandRun, RunLabel } from '../../command-runs.js';
import type { RunRequest } from '../../run-request.js';

/** How long a done run's chip stays, from the run's end: time to notice it among several panels. */
export const DONE_CHIP_MS = 10_000;

/** running: oldest start first. result: how the last one to end did, while that is still news. */
export interface CommandChips { running: CommandRun[]; result?: CommandRun }

const startOf = (run: CommandRun): number => Date.parse(run.startedAt);
const endOf = (run: CommandRun): number => (run.endedAt === undefined ? Number.NaN : Date.parse(run.endedAt)); // NaN: every comparison is false

/** seen: the pty ids of the failures whose console was opened. */
export function commandChips(runs: readonly CommandRun[], activityId: string, seen: ReadonlySet<string>, now: number): CommandChips {
  const own = runs.filter((run) => run.activityId === activityId);
  const isNews = (run: CommandRun): boolean => {
    if (run.state === 'running' || run.stopped) return false;
    const end = endOf(run);
    if (!own.every((other) => other === run || startOf(other) < end)) return false; // the user moved on
    return run.state === 'failed' ? !seen.has(run.ptyId) : now - end < DONE_CHIP_MS;
  };
  const running = own.filter((run) => run.state === 'running').sort((a, b) => startOf(a) - startOf(b));
  const result = own.filter(isNews).sort((a, b) => endOf(b) - endOf(a)).at(0);
  return { running, ...(result === undefined ? {} : { result }) };
}

/** The command's name, or the typed line. */
export const runName = (run: RunLabel): string => (run.name === undefined ? run.line : run.name);

const SECOND_MS = 1000;
const MINUTE_S = 60;
const HOUR_S = 3600;
const pad = (n: number): string => String(n).padStart(2, '0');

/** 0:08, 1:05, 1:02:03. A clock behind the server's reads 0:00. */
export function stopwatch(ms: number): string {
  const total = Math.max(0, Math.floor(ms / SECOND_MS));
  const hours = Math.floor(total / HOUR_S);
  const minutes = Math.floor((total % HOUR_S) / MINUTE_S);
  const seconds = pad(total % MINUTE_S);
  return hours > 0 ? `${hours}:${pad(minutes)}:${seconds}` : `${minutes}:${seconds}`;
}

/** What ↵ runs: the command a text names exactly, with its env and timeout, else the text as a line; undefined when blank. */
export function askOf(text: string, commands: readonly string[]): RunRequest | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  return commands.includes(trimmed) ? { command: trimmed } : { line: trimmed };
}
