// The monitor sidebar's máquina and daemon (#984), their rules alone: what rises, what a chart draws, whose the memory is, which sync is late.
import type { HealthPoint, HealthSnapshot, Usage } from '../../health/types.js';
import { HIVE_SOURCE, taskLabel } from '../../tasks.js';
import type { SourceConfig, SourceFields, SourceSync } from '../../types.js';
import { currentLanguage, LOCALE, t } from '@/i18n';
import { type Activity, activityKey, isTask } from '@/lib/activities';
import { readAgo } from '@/lib/agent-usage';
import { QUOTA_RESERVE_RATIO } from '@/lib/usage';

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const SPAN_MINUTES = 30; // mirrors src/health/history.ts: what the daemon keeps
const SPAN_MS = SPAN_MINUTES * MINUTE_MS;
const GAP_MS = 60_000; // the daemon samples every 10 s: a longer gap is a computer that slept
const TREND_MIN_MS = 5 * MINUTE_MS;
const TREND_ENDS = 6; // a minute at each end, so one odd sample is no trend
const AXIS = 100;
const MB = 1024 * 1024;
const GB = 1024 * MB;
const WHOLE_FROM = 100; // from 100 GB a decimal says nothing

/** An idle source is polled every 5 minutes, on a 30 s tick; the rest is slack. */
export const LATE_MS = 6 * MINUTE_MS;
/** What counts as rising: a starting point, not measured. */
export const SWAP_RISE = 100 * MB;
export const MEMORY_RISE = 0.03; // of the total
/** A figure not read. */
export const NOT_READ = '—';

export type Trend = { kind: 'unknown' } | { kind: 'steady' } | { kind: 'rising'; by: number; minutes: number };

const mean = (points: readonly HealthPoint[]): number => points.reduce((sum, { value }) => sum + value, 0) / points.length;
const spanOf = (points: readonly HealthPoint[]): number => (points.at(-1)?.at ?? 0) - (points.at(0)?.at ?? 0);
const minutesOf = (ms: number): number => Math.min(SPAN_MINUTES, Math.max(1, Math.round(ms / MINUTE_MS)));

/** The end of the history against its start. A fall is steady: the design words only a rise. */
export function trendOf(points: readonly HealthPoint[], threshold: number): Trend {
  const span = spanOf(points);
  if (span < TREND_MIN_MS || points.length < 2 * TREND_ENDS) return { kind: 'unknown' };
  const by = mean(points.slice(-TREND_ENDS)) - mean(points.slice(0, TREND_ENDS));
  return by >= threshold ? { kind: 'rising', by, minutes: minutesOf(span) } : { kind: 'steady' };
}

export const averageOf = (points: readonly HealthPoint[]): { value: number; minutes: number } | undefined =>
  (points.length === 0 ? undefined : { value: mean(points), minutes: minutesOf(spanOf(points)) });

// The history cut where the computer slept
const runsOf = (points: readonly HealthPoint[]): readonly (readonly HealthPoint[])[] => {
  const starts = points.flatMap((point, i) => (i === 0 || point.at - points[i - 1].at > GAP_MS ? [i] : []));
  return starts.map((start, n) => points.slice(start, starts[n + 1]));
};

export interface ChartPoint { x: number; y: number }

/** The chart's unbroken lines. x: 0 to 100 over the 30 minutes before `now`; y: 0 to 100, downwards. */
export function chartLines(points: readonly HealthPoint[], max: number, now: number): readonly (readonly ChartPoint[])[] {
  if (max <= 0) return [];
  const start = now - SPAN_MS;
  const within = (value: number): number => Math.min(AXIS, Math.max(0, value));
  return runsOf(points.filter(({ at }) => at >= start))
    .filter((run) => run.length > 1)
    .map((run) => run.map(({ at, value }) => ({ x: within(((at - start) / SPAN_MS) * AXIS), y: within(AXIS - (value / max) * AXIS) })));
}

/** The used memory in two, in bytes. The Hive's sum counts a shared page more than once and holds the distros', so it may pass the machine's. */
export function memorySplit(memory: Usage | undefined, hiveRam: number | undefined): { hive: number; rest: number } | undefined {
  if (memory === undefined || hiveRam === undefined) return undefined;
  const hive = Math.min(hiveRam, memory.used);
  return { hive, rest: memory.used - hive };
}

type SourceType = SourceFields['type'];
/** type: local is the Hive's own tasks; absent with no config at hand. */
export interface SourceRow { name: string; type?: SourceType | 'local'; polledAt?: string; error?: string; isLate: boolean }
export interface SourceRowsInput {
  syncs: Readonly<Record<string, SourceSync>>; configs?: readonly Pick<SourceConfig, 'name' | 'type'>[]; hasHiveSource: boolean; health?: HealthSnapshot; now: number;
}

// When the computer last woke: where the newest unbroken run of samples starts. After a long sleep the history holds only what came since. With the
// reads failing the history stands still by itself, and says nothing of a sleep
function wokeAt({ machine, history }: HealthSnapshot, now: number): number | undefined {
  const run = runsOf(history.memory).at(-1);
  const newest = run?.at(-1);
  if (machine.memory === undefined || run === undefined || newest === undefined) return undefined;
  return now - newest.at > GAP_MS ? now : run[0].at;
}

const isLow = ({ quota }: SourceSync): boolean => quota !== undefined && quota.remaining < quota.limit * QUOTA_RESERVE_RATIO;

// From the latest moment the source could have been polled. With no health the daemon is not answering, and the state the page holds is old for that
function isLate(sync: SourceSync, health: HealthSnapshot | undefined, now: number): boolean {
  const { polledAt, error, backoffUntil, quota } = sync;
  if (health === undefined || (polledAt === undefined && error === undefined)) return false; // never polled, nothing wrong: just added
  const moments = [
    Date.parse(polledAt ?? ''), now - health.daemon.uptime * SECOND_MS, Date.parse(backoffUntil ?? ''),
    isLow(sync) ? Date.parse(quota?.resetsAt ?? '') : Number.NaN, wokeAt(health, now) ?? Number.NaN,
  ].filter((at) => !Number.isNaN(at));
  return now - Math.max(...moments) > LATE_MS;
}

/** One row per source, in the config's order, then the Hive's own tasks, which nothing syncs. */
export function sourceRows({ syncs, configs, hasHiveSource, health, now }: SourceRowsInput): readonly SourceRow[] {
  const sources: readonly { name: string; type?: SourceType }[] = configs ?? Object.keys(syncs).map((name) => ({ name }));
  const rows = sources.map(({ name, type }): SourceRow => {
    const sync: SourceSync = Object.hasOwn(syncs, name) ? syncs[name] : {};
    return { name, type, polledAt: sync.polledAt, error: sync.error, isLate: isLate(sync, health, now) };
  });
  return hasHiveSource ? [...rows, { name: HIVE_SOURCE, type: 'local', isLate: false }] : rows;
}

export function syncAge({ type, polledAt }: SourceRow, now: number): string {
  if (type === 'local') return t('usage.ago.now');
  if (polledAt === undefined) return NOT_READ;
  const age = now - Date.parse(polledAt);
  return age >= 0 && age < MINUTE_MS ? t('monitor.daemon.seconds', { n: Math.floor(age / SECOND_MS) }) : readAgo(polledAt, now);
}

export interface IdleActivity { key: string; workspace: string; label: string }

// The id alone, as taskLabel writes it: the sentence has no room for titles
const shortLabel = (activity: Activity): string =>
  (isTask(activity) ? taskLabel({ ...activity.task, item: { ...activity.task.item, title: '' } }) : t('monitor.machine.local', { workspace: activity.workspace }));

/** Who holds memory with nothing of theirs running. The daemon names an activity by its id in the store, the page by its key; one the page does not
 * list has no name to show, so its memory is left out too. */
export function idleHolders(notRunning: HealthSnapshot['notRunning'], activities: readonly Activity[]): { activities: readonly IdleActivity[]; ram: number } {
  const byId = new Map(activities.map((entry) => [entry.activity.id, entry]));
  const held = (notRunning?.activities ?? []).flatMap(({ activityId, ram }) => {
    const entry = byId.get(activityId);
    return entry === undefined ? [] : [{ ram, idle: { key: activityKey(entry), workspace: entry.activity.workspace, label: shortLabel(entry) } }];
  });
  return { activities: held.map(({ idle }) => idle), ram: held.reduce((sum, { ram }) => sum + ram, 0) };
}

const digits = (value: number): string => value.toLocaleString(LOCALE[currentLanguage()], { maximumFractionDigits: value >= WHOLE_FROM ? 0 : 1 });

/** 186 MB, 24.3 GB: powers of 1024, as a machine's memory is sold. */
export const sizeText = (bytes: number): string => (bytes === 0 || bytes >= GB ? `${digits(bytes / GB)} GB` : `${digits(Math.round(bytes / MB))} MB`);
/** 24.3 / 32 GB. */
export const usageText = ({ used, total }: Usage): string => `${digits(used / GB)} / ${digits(total / GB)} GB`;
