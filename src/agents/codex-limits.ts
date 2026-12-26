// Codex's plan limits (#929): the rate_limits each token_count of a rollout carries (finding §9). The newest rollout that has one speaks for
// the account: it also sees the user's own Codex use outside the Hive. #1334: read on the machine that has Codex, which the server picks.
import type { Machine } from '../machine.js';
import { isUnavailable } from '../machines.js';
import { collectWindows, isPercent, isRecord, PERCENT_MAX } from '../rate-limits.js';
import type { RateLimits, RateLimitWindow } from '../types.js';
import { dateFolders, parseRolloutLine, rolloutsIn, sessionsRoot } from './codex-transcript.js';
import { eachLine } from './jsonl.js';

type CodexDisk = Pick<Machine, 'fs' | 'paths' | 'info'>;

const MS_PER_SECOND = 1000;
// ponytail: only the durations seen or assumed: the free plan's 30 days (finding §9), a paid plan's 5 h and week (unverified). Any other is
// dropped; add its key here once a plan shows one
const WINDOW_KEYS: ReadonlyMap<number, string> = new Map([[300, 'five_hour'], [10_080, 'seven_day'], [43_200, 'thirty_day']]);
// ponytail: the newest 5 rollouts, each read whole every 5 minutes; past them a reading is stale anyway. A distro's rollout over the link's
// 64 MiB frame fails and is skipped. Tail-read if rollouts ever weigh
const PLAN_FILES_MAX = 5;

// `used_percent` from 0 (clamped to 100) and `resets_at` as positive integer epoch seconds. A past reset is kept (#557): Codex writes
// rate_limits only while it is used, so an idle account's newest rollout carries only past windows, and they are still the truth (nothing
// used since). The views show such a window as reset (shownWindow in src/ui/lib/usage.ts)
function parseWindow(raw: unknown): RateLimitWindow | undefined {
  if (!isRecord(raw) || !isPercent(raw.used_percent)) return undefined;
  const { resets_at: resetsAt } = raw;
  if (typeof resetsAt !== 'number' || !Number.isInteger(resetsAt) || resetsAt <= 0) return undefined;
  const reset = new Date(resetsAt * MS_PER_SECOND);
  if (Number.isNaN(reset.getTime())) return undefined;
  return { usedPercent: Math.min(raw.used_percent, PERCENT_MAX), resetsAt: reset.toISOString() };
}

/** A token_count's `rate_limits` → the persisted shape: primary and secondary, each keyed by its window_minutes. */
export function parseCodexRateLimits(raw: unknown, now: Date): RateLimits | undefined {
  if (!isRecord(raw)) return undefined;
  const keyed = [raw.primary, raw.secondary].flatMap((window): [string, unknown][] => {
    const key = isRecord(window) && typeof window.window_minutes === 'number' ? WINDOW_KEYS.get(window.window_minutes) : undefined;
    return key === undefined ? [] : [[key, window]];
  });
  return collectWindows(Object.fromEntries(keyed), parseWindow, now);
}

// `fallback` for a file that fails to read. A machine that went away is no file's failure: the next call would start its helper again and
// wake a distro that was shut down, so the reading ends
const unlessGone = <T>(fallback: T) => (err: unknown): T => {
  if (isUnavailable(err)) throw err;
  return fallback;
};

// A rollout's last token_count that carries rate_limits; only a line naming the key is parsed
async function lastRateLimits(machine: CodexDisk, path: string): Promise<unknown> {
  let last: unknown;
  await eachLine(machine, path, (text) => {
    if (!text.includes('"rate_limits"')) return;
    const line = parseRolloutLine(text);
    if (line?.type === 'event_msg' && line.payload.type === 'token_count' && isRecord(line.payload.rate_limits)) last = line.payload.rate_limits;
  });
  return last;
}

// The file Codex wrote last speaks first
async function newestFirst({ fs }: CodexDisk, files: string[]): Promise<string[]> {
  const times = await Promise.all(files.map((file) => fs.lstat(file).then((s) => s.mtimeMs).catch(unlessGone(-1))));
  return files.map((file, i) => ({ file, at: times[i] })).sort((a, b) => b.at - a.at).map(({ file }) => file);
}

// Up to `max` rollouts: the newest date folder first and, inside one, the newest file first
async function newestRollouts(machine: CodexDisk, max: number): Promise<string[]> {
  let picked: string[] = [];
  for (const folder of [...(await dateFolders(machine, sessionsRoot(machine.info(), machine.paths)))].reverse()) {
    if (picked.length >= max) break;
    await machine.fs.lstat(folder).catch(unlessGone(undefined)); // rolloutsIn reads a machine that went away as an empty folder, and the next one would wake it
    picked = [...picked, ...(await newestFirst(machine, await rolloutsIn(machine, folder)))];
  }
  return picked.slice(0, max);
}

/** The newest rollout's plan reading on `machine` (#929, #1334): its last rate_limits; a newer rollout without any hands over to the next. A
 * rollout that fails to read is skipped. No reading throws its reason (#557), which planLimitsReading turns into the agent's failure and
 * hive.log shows: no rollout, none among the newest PLAN_FILES_MAX with rate_limits, one whose windows are all of unknown length, or a
 * machine that went away. No reason of its own names a path. */
export async function readCodexPlanLimits(machine: CodexDisk, now: () => Date = () => new Date()): Promise<RateLimits> {
  const files = await newestRollouts(machine, PLAN_FILES_MAX);
  if (files.length === 0) throw new Error('no Codex rollout found');
  for (const file of files) {
    const raw = await lastRateLimits(machine, file).catch(unlessGone(undefined));
    if (raw === undefined) continue;
    const reading = parseCodexRateLimits(raw, now());
    if (reading === undefined) throw new Error('rate_limits carries no known window');
    return reading;
  }
  throw new Error(`none of the newest ${PLAN_FILES_MAX} rollouts carries rate_limits`);
}
