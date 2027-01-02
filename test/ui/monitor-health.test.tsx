import { beforeEach, expect, test } from 'vitest';
import type { SourceSync } from '../../src/types.js';
import { setLanguage } from '@/i18n';
import { averageOf, chartLines, idleHolders, LATE_MS, memorySplit, sizeText, type SourceRow, sourceRows, syncAge, trendOf, usageText } from '@/lib/monitor-health';
import { activityIdOf } from '../fixtures/work.js';
import { GB, healthOf, MB, NOW, series } from './health-fixtures.js';
import { MONITOR_ACTIVITIES } from './monitor-fixtures.js';

beforeEach(() => setLanguage('pt'));

const MINUTE = 60_000;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

test('a trend compares the end with the start: rising at the threshold, steady under it and on a fall (#984)', () => {
  // 5 minutes: 31 points, the first 6 at 0 and the last 6 at 100
  const rise = series(5, (i) => (i < 6 ? 0 : i >= 25 ? 100 : 50));
  expect(trendOf(rise, 100)).toEqual({ kind: 'rising', by: 100, minutes: 5 });
  expect(trendOf(rise, 101)).toEqual({ kind: 'steady' });
  expect(trendOf(series(5, (i) => 100 - i), 1)).toEqual({ kind: 'steady' });
});

test('a trend is unknown under 5 minutes or 12 points, and never says more than 30 minutes (#984)', () => {
  expect(trendOf([], 1)).toEqual({ kind: 'unknown' });
  expect(trendOf(series(4, (i) => i), 1)).toEqual({ kind: 'unknown' });
  expect(trendOf(series(10, (i) => i).filter((_, i) => i % 6 === 0), 1)).toEqual({ kind: 'unknown' }); // 11 points in 10 minutes
  expect(trendOf(series(31, (i) => i), 1)).toMatchObject({ kind: 'rising', minutes: 30 });
});

test('an average carries the minutes it covers, 1 at least, and there is none without a point (#984)', () => {
  expect(averageOf(series(12, () => 40))).toEqual({ value: 40, minutes: 12 });
  expect(averageOf([{ at: NOW, value: 7 }])).toEqual({ value: 7, minutes: 1 });
  expect(averageOf([])).toBeUndefined();
});

test('the chart\'s axis is always 30 minutes: a short history is drawn at the right (#984)', () => {
  const [line, ...others] = chartLines(series(10, () => 25), 100, NOW);
  expect(others).toEqual([]);
  expect(line[0].x).toBeCloseTo(66.67, 1);
  expect(line.at(-1)).toEqual({ x: 100, y: 75 });
});

test('a gap over 60 s breaks the chart\'s line, an old point is dropped and a lone one draws nothing (#984)', () => {
  const slept = [...series(5, () => 1, NOW - 15 * MINUTE), ...series(5, () => 1)];
  expect(chartLines(slept, 2, NOW)).toHaveLength(2);
  expect(chartLines(series(40, () => 1), 2, NOW)[0][0].x).toBe(0);
  expect(chartLines([{ at: NOW, value: 1 }], 2, NOW)).toEqual([]);
  expect(chartLines(series(5, () => 1), 0, NOW)).toEqual([]);
});

test('the memory split never passes what the machine uses, and needs both figures (#984)', () => {
  expect(memorySplit({ used: 24, total: 32 }, 20)).toEqual({ hive: 20, rest: 4 });
  expect(memorySplit({ used: 24, total: 32 }, 30)).toEqual({ hive: 24, rest: 0 }); // resident memory counts a shared page more than once
  expect(memorySplit(undefined, 20)).toBeUndefined();
  expect(memorySplit({ used: 24, total: 32 }, undefined)).toBeUndefined();
});

const isLate = (sync: SourceSync, health: Parameters<typeof sourceRows>[0]['health'] = healthOf()): boolean =>
  sourceRows({ syncs: { roadmap: sync }, hasHiveSource: false, health, now: NOW })[0].isLate;
const OLD = { polledAt: ago(60 * MINUTE) };

test('a sync is late past 6 minutes (#984)', () => {
  expect(LATE_MS).toBe(6 * MINUTE);
  expect(isLate({ polledAt: ago(6 * MINUTE) })).toBe(false);
  expect(isLate({ polledAt: ago(6 * MINUTE + 1000) })).toBe(true);
});

test('the time a source waits out a rate limit does not count, nor the 6 minutes after it (#984)', () => {
  expect(isLate({ ...OLD, backoffUntil: ago(-MINUTE) })).toBe(false);
  expect(isLate({ ...OLD, backoffUntil: ago(5 * MINUTE) })).toBe(false);
  expect(isLate({ ...OLD, backoffUntil: ago(7 * MINUTE) })).toBe(true);
  const quota = (remaining: number, resetsAt: string): SourceSync => ({ ...OLD, quota: { limit: 5000, remaining, resetsAt, at: ago(60 * MINUTE) } });
  expect(isLate(quota(100, ago(-MINUTE)))).toBe(false);
  expect(isLate(quota(100, ago(5 * MINUTE)))).toBe(false);
  expect(isLate(quota(100, ago(7 * MINUTE)))).toBe(true);
  expect(isLate(quota(4000, ago(-MINUTE)))).toBe(true); // plenty left: nothing waits for the reset
});

test('the time the computer slept does not count, whatever its length, nor the daemon\'s start (#984)', () => {
  const shortSleep = [...series(5, () => 1, NOW - 11 * MINUTE), ...series(1, () => 1)];
  const longSleep = [{ at: NOW - 10_000, value: 1 }]; // 2 hours: the history kept nothing from before
  const justWoke = series(5, () => 1, NOW - 120 * MINUTE); // no sample since
  for (const memory of [shortSleep, longSleep, justWoke]) expect(isLate(OLD, healthOf({ history: { memory } }))).toBe(false);
  expect(isLate(OLD, healthOf({ daemon: { uptime: 60 }, history: { memory: [] } }))).toBe(false);
});

test('reads that fail with the computer awake do not hide a late sync (#984)', () => {
  expect(isLate(OLD, healthOf({ machine: { memory: undefined }, history: { memory: series(5, () => 1, NOW - 20 * MINUTE) } }))).toBe(true);
});

test('a source never polled is late only with an error, and nothing is late with no health (#984)', () => {
  expect(isLate({})).toBe(false);
  expect(isLate({ error: 'no login' })).toBe(true);
  expect(sourceRows({ syncs: { roadmap: OLD }, hasHiveSource: false, health: undefined, now: NOW })[0].isLate).toBe(false);
});

test('the sources go in the config\'s order with their type, then the Hive\'s own while it is on; with no config, by name (#984)', () => {
  const syncs = { SITE: { polledAt: ago(MINUTE) }, roadmap: { error: 'x' } };
  const configs = [{ name: 'roadmap', type: 'github' as const }, { name: 'SITE', type: 'jira' as const }, { name: 'new', type: 'clickup' as const }];
  const rows = sourceRows({ syncs, configs, hasHiveSource: true, health: healthOf(), now: NOW });
  expect(rows.map(({ name, type }) => [name, type])).toEqual([['roadmap', 'github'], ['SITE', 'jira'], ['new', 'clickup'], ['hive', 'local']]);
  expect(rows.map((row) => row.isLate)).toEqual([true, false, false, false]);
  expect(sourceRows({ syncs, hasHiveSource: false, health: healthOf(), now: NOW }).map(({ name, type }) => [name, type])).toEqual([['SITE', undefined], ['roadmap', undefined]]);
});

test('a sync\'s age is in seconds under a minute; never polled is a dash, the Hive\'s own is now (#984)', () => {
  const row = (over: Partial<SourceRow>): SourceRow => ({ name: 'a', type: 'github', isLate: false, ...over });
  expect(syncAge(row({ polledAt: ago(40_000) }), NOW)).toBe('há 40 s');
  expect(syncAge(row({ polledAt: ago(MINUTE) }), NOW)).toBe('há 1 min');
  expect(syncAge(row({}), NOW)).toBe('—');
  expect(syncAge(row({ type: 'local' }), NOW)).toBe('agora');
});

test('who holds memory is found by the activity\'s id, a local one too; one not listed goes with its memory (#984)', () => {
  const local = MONITOR_ACTIVITIES.find((activity) => activity.kind === 'local')!;
  const notRunning = { at: NOW, activities: [{ activityId: activityIdOf('I2'), ram: 3 }, { activityId: 'gone', ram: 50 }, { activityId: local.activity.id, ram: 2 }] };
  expect(idleHolders(notRunning, MONITOR_ACTIVITIES)).toEqual({
    activities: [{ key: 'I2', workspace: 'hive', label: '#2' }, { key: 'local/hive', workspace: 'hive', label: 'local · hive' }], ram: 5,
  });
  expect(idleHolders(undefined, MONITOR_ACTIVITIES)).toEqual({ activities: [], ram: 0 });
});

test('sizes read in MB under 1 GB and in GB over it, one decimal, in the language\'s digits (#984)', () => {
  expect([sizeText(186 * MB), sizeText(24.3 * GB), sizeText(32 * GB), sizeText(411.7 * GB), sizeText(0)]).toEqual(['186 MB', '24,3 GB', '32 GB', '412 GB', '0 GB']);
  expect(usageText({ used: 24.3 * GB, total: 32 * GB })).toBe('24,3 / 32 GB');
  setLanguage('en');
  expect(sizeText(24.3 * GB)).toBe('24.3 GB');
});
