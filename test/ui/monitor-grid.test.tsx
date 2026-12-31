import { expect, test } from 'vitest';
import type { Activity, TaskActivity } from '@/lib/activities';
import { columnsFor, type GridPanel, isBelow, matchingPanels, packPanels, pinnedCounts, settleOrder } from '@/lib/monitor-grid';
import { DEFAULT_MONITOR_VIEW, type MonitorFilter, type MonitorView, type PanelSize } from '@/lib/monitor-view';
import { liveTask, S1, taskOf } from './monitor-panel-harness';

// Which panels the monitor's grid shows, in what order and where (#965)
const live = (n: number, status: TaskActivity['status']): Activity => ({ ...liveTask(`I${n}`, `W${n}`, S1), status });
const viewOf = (filter: MonitorFilter, pins: readonly string[] = [], size: PanelSize = '1x1'): MonitorView =>
  ({ ...DEFAULT_MONITOR_VIEW, filter, pins: pins.map((activity) => ({ activity, size })) });
const keys = (panels: readonly GridPanel[]): string[] => panels.map(({ key }) => key);

test('pinned: the pins\' order; a pin whose activity is not listed is skipped (#965)', () => {
  const activities = [live(1, 'working'), taskOf('I2', { status: 'empty' }), live(3, 'waiting')];
  expect(keys(matchingPanels(activities, viewOf('pinned', ['I3', 'I9', 'I2'])))).toEqual(['I3', 'I2']);
});

test('active: every live run, most urgent first, an external wait after working, equal ones in the order given (#965)', () => {
  const activities = [live(1, 'external'), live(2, 'working'), live(3, 'empty'), live(4, 'backoff'), live(5, 'waiting'), live(6, 'approval'), live(7, 'working'), taskOf('I8', { status: 'approval' })];
  expect(keys(matchingPanels(activities, viewOf('active')))).toEqual(['I5', 'I6', 'I4', 'I2', 'I7', 'I1', 'I3']);
});

test('needsYou: only waiting and approval, pinned or not, an approval with no run too (#965)', () => {
  const activities = [live(1, 'working'), taskOf('I2', { status: 'approval' }), live(3, 'waiting'), live(4, 'external')];
  const panels = matchingPanels(activities, viewOf('needsYou', ['I3']));
  expect(panels.map(({ key, isPinned }) => [key, isPinned])).toEqual([['I3', true], ['I2', false]]);
});

test('a pinned panel keeps its size under every filter, an unpinned one is 1x1 (#965)', () => {
  const activities = [live(1, 'waiting'), live(2, 'waiting')];
  const sizes = (filter: MonitorFilter) => matchingPanels(activities, viewOf(filter, ['I1'], '2x1')).map(({ size }) => size);
  expect([sizes('pinned'), sizes('active'), sizes('needsYou')]).toEqual([['2x1'], ['2x1', '1x1'], ['2x1', '1x1']]);
});

test('the settled order: a status moves nothing, a leaver closes its place, newcomers go last by urgency (#965)', () => {
  const active = viewOf('active');
  const order = (previous: string[], ...activities: Activity[]): string[] => keys(settleOrder(previous, matchingPanels(activities, active)));
  expect(order([], live(1, 'working'), live(2, 'waiting'))).toEqual(['I2', 'I1']);
  expect(order(['I2', 'I1'], live(1, 'waiting'), live(2, 'working'))).toEqual(['I2', 'I1']);
  expect(order(['I3', 'I2', 'I1'], live(1, 'working'), live(3, 'working'))).toEqual(['I3', 'I1']);
  expect(order(['I1'], live(1, 'working'), live(2, 'working'), live(3, 'waiting'))).toEqual(['I1', 'I3', 'I2']);
});

test('the columns: as many of 300px as fit, never above the chosen count nor under one (#965)', () => {
  expect([956, 955, 644, 643, 100, 0].map((width) => columnsFor(width, 3))).toEqual([3, 2, 2, 1, 1, 1]);
  expect([columnsFor(3000, 2), columnsFor(3000, 4)]).toEqual([2, 4]);
});

test('the packing: each panel takes the first free cell where it fits, and the rows are counted, not guessed (#965)', () => {
  const rowsOf = (size: PanelSize, n: number): number => packPanels(Array<PanelSize>(n).fill(size), 3).rows;
  expect([rowsOf('1x1', 0), rowsOf('1x1', 6), rowsOf('1x1', 7), rowsOf('2x1', 4)]).toEqual([0, 2, 3, 4]);
  expect(packPanels(['2x1', '2x1', '1x1'], 3).cells).toEqual([
    { column: 0, row: 0, columns: 2, rows: 1 }, { column: 0, row: 1, columns: 2, rows: 1 }, { column: 2, row: 0, columns: 1, rows: 1 },
  ]);
  expect(packPanels(['2x2', '1x1'], 1)).toEqual({ cells: [{ column: 0, row: 0, columns: 1, rows: 2 }, { column: 0, row: 2, columns: 1, rows: 1 }], rows: 3 });
});

test('below: of seven panels in 800px one at the top and none at the end of the scroll; never with two rows (#965)', () => {
  const below = (n: number, scrollTop: number, height = 800): number => {
    const { cells, rows } = packPanels(Array<PanelSize>(n).fill('1x1'), 3);
    return cells.filter((cell) => isBelow(cell, { rows, scrollTop, height })).length;
  };
  expect([below(7, 0), below(7, 238), below(6, 0, 100)]).toEqual([1, 0, 0]);
});

test('the counts are of the listed pinned activities, the same under every filter but for below (#965)', () => {
  const activities = [live(1, 'waiting'), taskOf('I2', { status: 'approval' }), live(3, 'working'), live(4, 'waiting')];
  const counts = (filter: MonitorFilter, below: string[]) => pinnedCounts(activities, viewOf(filter, ['I1', 'I2', 'I3', 'I9']), new Set(below));
  expect(counts('pinned', ['I3'])).toEqual({ pinned: 3, below: 1, waiting: 1, approval: 1 });
  expect(counts('active', ['I4'])).toEqual({ pinned: 3, below: 0, waiting: 1, approval: 1 });
  expect(counts('needsYou', [])).toEqual({ pinned: 3, below: 0, waiting: 1, approval: 1 });
});
