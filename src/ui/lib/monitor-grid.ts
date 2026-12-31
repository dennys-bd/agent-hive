// Which panels the monitor's grid shows, in what order and in which cell (#965). Pure: the component measures, these decide. The cells are
// computed and not left to CSS's dense flow, so the header can say how many panels are below without reading the layout back.
import { type Activity, activityKey } from '@/lib/activities';
import { panelStatus } from '@/lib/monitor-panel';
import type { MonitorColumns, MonitorView, PanelSize } from '@/lib/monitor-view';
import type { TaskState } from '@/lib/status';

/** px. A panel is never narrower than MIN_PANEL while more than one column shows. */
export const MIN_PANEL = 300;
export const GAP = 12;
export const SIDE_PADDING = 16;
/** A row's height once they no longer share the grid's: from the third on. */
export const ROW_HEIGHT = 330;
export const MAX_SHARED_ROWS = 2;

export interface GridPanel { key: string; activity: Activity; size: PanelSize; isPinned: boolean }
/** column and row from 0; columns and rows are its spans. */
export interface PanelCell { column: number; row: number; columns: number; rows: number }
/** cells: in the panels' order. */
export interface PackedGrid { cells: readonly PanelCell[]; rows: number }
export interface PinnedCounts { pinned: number; below: number; waiting: number; approval: number }

// Not urgencyIndex: it does not know external, which would come first. After working, as the activities view groups them
const RANK: Record<TaskState, number> = { waiting: 0, approval: 1, backoff: 2, working: 3, external: 4, empty: 5, new: 5 };
const SPANS: Record<PanelSize, { columns: number; rows: number }> = {
  '1x1': { columns: 1, rows: 1 }, '2x1': { columns: 2, rows: 1 }, '1x2': { columns: 1, rows: 2 }, '2x2': { columns: 2, rows: 2 },
};

/** A live run, a terminal's included. */
export const isActive = (activity: Activity): boolean => activity.runs.length > 0;

// With or without a live run: an approval waits with no session running
export const isNeedingUser = (activity: Activity): boolean => ['waiting', 'approval'].includes(panelStatus(activity));

// A pin of an activity not listed is skipped and stays stored (monitor-view.ts)
const pinnedActivities = (activities: readonly Activity[], view: MonitorView): readonly Activity[] =>
  view.pins.flatMap((pin) => activities.find((activity) => activityKey(activity) === pin.activity) ?? []);

function panelOf(activity: Activity, view: MonitorView): GridPanel {
  const key = activityKey(activity);
  const pin = view.pins.find((one) => one.activity === key);
  return { key, activity, size: pin?.size ?? '1x1', isPinned: pin !== undefined };
}

/** The panels of the current filter: the pins in their order, or the matching activities, most urgent first. */
export function matchingPanels(activities: readonly Activity[], view: MonitorView): readonly GridPanel[] {
  if (view.filter === 'pinned') return pinnedActivities(activities, view).map((activity) => panelOf(activity, view));
  return activities
    .filter(view.filter === 'active' ? isActive : isNeedingUser)
    .map((activity) => panelOf(activity, view))
    .sort((a, b) => RANK[panelStatus(a.activity)] - RANK[panelStatus(b.activity)]);
}

/** `matching` in the order the user already sees: what still matches keeps its place and a newcomer goes last, so ⌃N reaches the panel the user
 * looked at. */
export function settleOrder(previous: readonly string[], matching: readonly GridPanel[]): readonly GridPanel[] {
  const kept = previous.flatMap((key) => matching.find((panel) => panel.key === key) ?? []);
  return [...kept, ...matching.filter((panel) => !previous.includes(panel.key))];
}

/** How many columns of MIN_PANEL fit `width`, the scroller's clientWidth: at least one. */
export const fittingColumns = (width: number): number => Math.max(1, Math.floor((width - 2 * SIDE_PADDING + GAP) / (MIN_PANEL + GAP)));

/** The columns drawn: the ones that fit, at most `chosen`. */
export const columnsFor = (width: number, chosen: MonitorColumns): number => Math.min(chosen, fittingColumns(width));

const placesOf = ({ column, row, columns, rows }: PanelCell): string[] =>
  Array.from({ length: columns * rows }, (_, i) => `${row + Math.floor(i / columns)}:${column + (i % columns)}`);

function firstFree(taken: ReadonlySet<string>, spans: { columns: number; rows: number }, columns: number): PanelCell {
  for (let row = 0; ; row += 1) {
    for (let column = 0; column + spans.columns <= columns; column += 1) {
      const cell = { column, row, ...spans };
      if (placesOf(cell).every((place) => !taken.has(place))) return cell;
    }
  }
}

/** Each panel in turn takes the first free cell from the top where it fits, as CSS's dense flow does. A span is cut to `columns`. */
export function packPanels(sizes: readonly PanelSize[], columns: number): PackedGrid {
  const taken = new Set<string>();
  const cells = sizes.map((size) => {
    const spans = SPANS[size];
    const cell = firstFree(taken, { columns: Math.min(spans.columns, columns), rows: spans.rows }, columns);
    for (const place of placesOf(cell)) taken.add(place);
    return cell;
  });
  return { cells, rows: Math.max(0, ...cells.map((cell) => cell.row + cell.rows)) };
}

/** The first free cell after the last panel in reading order (#967), where organizar's "fixar atividade" goes: a hole before a panel would read as a
 * place among them. */
export function cellAfter(cells: readonly PanelCell[], columns: number): PanelCell {
  const taken = new Set(cells.flatMap(placesOf));
  const cellAt = (at: number): PanelCell => ({ column: at % columns, row: Math.floor(at / columns), columns: 1, rows: 1 });
  let at = Math.max(-1, ...cells.map(({ column, row }) => row * columns + column)) + 1;
  while (placesOf(cellAt(at)).some((place) => taken.has(place))) at += 1;
  return cellAt(at);
}

/** Whether a panel's middle is under the visible bottom. Rows that share the height are all in sight. */
export function isBelow(cell: PanelCell, grid: { rows: number; scrollTop: number; height: number }): boolean {
  if (grid.rows <= MAX_SHARED_ROWS) return false;
  const top = GAP + cell.row * (ROW_HEIGHT + GAP);
  const height = cell.rows * ROW_HEIGHT + (cell.rows - 1) * GAP;
  return top + height / 2 > grid.scrollTop + grid.height;
}

/** What the header says of the pinned activities, whatever the filter. below: the keys in view that are below. */
export function pinnedCounts(activities: readonly Activity[], view: MonitorView, below: ReadonlySet<string>): PinnedCounts {
  const pinned = pinnedActivities(activities, view);
  const withStatus = (status: TaskState): number => pinned.filter((activity) => panelStatus(activity) === status).length;
  return {
    pinned: pinned.length, below: pinned.filter((activity) => below.has(activityKey(activity))).length,
    waiting: withStatus('waiting'), approval: withStatus('approval'),
  };
}
