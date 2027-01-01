import { type RefObject, useEffect, useRef, useState } from 'react';
import { MonitorBar } from '@/components/monitor/MonitorBar';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { MonitorEmpty } from '@/components/monitor/MonitorEmpty';
import { MonitorPanel } from '@/components/monitor/MonitorPanel';
import { PinCell, useOrganizeEscape } from '@/components/monitor/Organize';
import { type OrganizeGrid, useOrganizeGrid } from '@/components/monitor/use-organize-grid';
import { type CommandRuns, useCommandRuns } from '@/hooks/use-command-runs';
import { type Activity, activityKey } from '@/lib/activities';
import { closePicker, focusPanel, isDomFocusOnNothing, readMonitorFocus, setPanelsInView, useMonitorFocus } from '@/lib/monitor-focus';
import {
  cellAfter, columnsFor, fittingColumns, GAP, type GridPanel, isBelow, matchingPanels, MAX_SHARED_ROWS, MIN_PANEL, type PackedGrid, packPanels, pinnedCounts, ROW_HEIGHT, settleOrder, SIDE_PADDING,
} from '@/lib/monitor-grid';
import { byWorkspace } from '@/lib/monitor-sidebar';
import { type MonitorFilter, type MonitorView, readIsOrganizing, useIsOrganizing, useMonitorView, withFilter } from '@/lib/monitor-view';

interface ScrollBox { width: number; height: number; scrollTop: number }
interface Settled { filter: MonitorFilter; keys: readonly string[] }

const isSameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((key, i) => key === b[i]);

// The order the user sees, settled when the filter or the monitor is entered. Set while rendering, so no frame shows another order; it settles in
// one more pass, since an order settled again is itself
function useSettledPanels(activities: readonly Activity[], view: MonitorView): readonly GridPanel[] {
  const { filter } = view;
  const [settled, setSettled] = useState<Settled>({ filter, keys: [] });
  const matching = matchingPanels(activities, view);
  const panels = filter === 'pinned' ? matching : settleOrder(settled.filter === filter ? settled.keys : [], matching);
  const keys = panels.map(({ key }) => key);
  if (settled.filter !== filter || !isSameList(settled.keys, keys)) setSettled({ filter, keys });
  return panels;
}

// Undefined until the first measure
function useScrollBox(scroller: RefObject<HTMLDivElement | null>): ScrollBox | undefined {
  const [box, setBox] = useState<ScrollBox>();
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return undefined;
    const read = (): void => {
      const next = { width: element.clientWidth, height: element.clientHeight, scrollTop: element.scrollTop };
      setBox((last) => (last?.width === next.width && last.height === next.height && last.scrollTop === next.scrollTop ? last : next));
    };
    const observer = new ResizeObserver(read);
    observer.observe(element);
    element.addEventListener('scroll', read, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', read);
    };
  }, [scroller]);
  return box;
}

// The drawn order goes to the focus store, whose only writer this is. A passive effect, after the panels' own on mount: a panel that arrives as the
// focused one leaves would find itself focused there and take the user's typing (#964). Returns what a pick calls: its panel gets the keyboard
// once it is in view, since the pick takes the picker away with the empty state
function usePanelsInView(keys: readonly string[], isReady: boolean): (key: string) => void {
  const picked = useRef<string>(undefined);
  const hasPublished = useRef(false);
  useEffect(() => {
    if (!isReady) return;
    setPanelsInView(keys);
    const { focused, isPicking } = readMonitorFocus();
    const isFirst = !hasPublished.current;
    hasPublished.current = true;
    if (picked.current !== undefined && keys.includes(picked.current)) {
      focusPanel(picked.current);
      picked.current = undefined;
    } else if (isFirst && focused !== undefined && !isPicking && isDomFocusOnNothing() && !readIsOrganizing()) focusPanel(focused); // the store was empty when the panels mounted
  });
  return (key) => { picked.current = key; };
}

// xterm focuses without scrolling, so a panel the user asks for is brought into sight here
function useFocusedInSight(scroller: RefObject<HTMLDivElement | null>, keys: readonly string[]): void {
  const { focused, keysRequest } = useMonitorFocus();
  const seen = useRef(keysRequest);
  const at = keys.findIndex((key) => key === focused);
  useEffect(() => {
    if (keysRequest === seen.current) return;
    seen.current = keysRequest;
    if (at >= 0) scroller.current?.children.item(at)?.scrollIntoView({ block: 'nearest' }); // the scroller's children are the panels, in order
  }, [scroller, keysRequest, at]);
}

// Where a dragged panel would land (#967), in the middle of the gap. Inside the panel's wrapper, so the scroller's children stay the panels in order
const DropLine = ({ side }: { side: 'before' | 'after' }) => (
  <span aria-hidden="true" data-drop-line={side} className={`pointer-events-none absolute inset-y-0 w-0.5 rounded-full bg-primary ${side === 'before' ? '-left-[7px]' : '-right-[7px]'}`} />
);

interface PanelsProps extends Omit<MonitorSlotProps, 'isShown' | 'activities' | 'sideTab' | 'isSideOpen' | 'syncs' | 'isSidebarOpen'> { panels: readonly GridPanel[]; cells: PackedGrid['cells']; expanded?: string; commandRuns: CommandRuns; organize?: OrganizeGrid }

// Keyed by activity, never by filter: a panel two filters show keeps its terminal. The expanded one (#966) hides the others and unmounts none, or each
// ⌃N would connect and replay a terminal again. `hidden` takes the place of `grid`: together the later class in the sheet would win
const Panels = ({ panels, cells, expanded, organize, ...rest }: PanelsProps) => panels.map(({ key, activity, isPinned, size }, i) => {
  const { column, columns, row, rows } = expanded === undefined ? cells[i] : { column: 0, columns: 1, row: 0, rows: 1 };
  const line = organize?.lineOf(key);
  return (
    <div
      key={key} className={expanded === undefined || expanded === key ? 'relative grid min-h-0 min-w-0 scroll-m-3' : 'hidden'}
      style={{ gridColumn: `${column + 1} / span ${columns}`, gridRow: `${row + 1} / span ${rows}` }}
    >
      <MonitorPanel activity={activity} position={i + 1} isPinned={isPinned} size={size} isExpanded={expanded === key} organize={organize?.panel(key)} {...rest} />
      {line !== undefined && <DropLine side={line} />}
    </div>
  );
});

// columnsFor drops a column before a panel goes under MIN_PANEL, so only a lone one can be short of room (#968). More of them take no minimum: the
// measured width is rounded, and a fraction of a pixel would show a scrollbar
const trackOf = (columns: number): string => (columns === 1 ? `minmax(${MIN_PANEL}px, 1fr)` : 'minmax(0, 1fr)');
const gridStyle = (columns: number, rows: number) => ({
  gap: GAP, padding: `${GAP}px ${SIDE_PADDING}px`, gridTemplateColumns: `repeat(${columns}, ${trackOf(columns)})`,
  gridTemplateRows: `repeat(${rows}, ${rows > MAX_SHARED_ROWS ? `${ROW_HEIGHT}px` : 'minmax(0, 1fr)'})`,
});

interface ShownGridProps extends Omit<MonitorSlotProps, 'isShown' | 'sideTab' | 'isSideOpen' | 'syncs' | 'isSidebarOpen'> { commandRuns: CommandRuns }

// Mounted only while the monitor shows, so coming back settles the order again
function ShownGrid({ activities, ...slot }: ShownGridProps) {
  const stored = useMonitorView();
  const isOrganizing = useIsOrganizing();
  const view = isOrganizing ? withFilter(stored, 'pinned') : stored; // organizar arranges the pins, whatever the filter, which stays stored (#967)
  const panels = useSettledPanels(activities, view);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useScrollBox(scroller);
  const isEmpty = panels.length === 0 && !isOrganizing;
  const keys = panels.map(({ key }) => key);
  // Before the first measure the store keeps its list: an empty one would lose the focus it holds
  const onPicked = usePanelsInView(keys, panels.length === 0 || box !== undefined);
  useFocusedInSight(scroller, keys);
  const organize = useOrganizeGrid(scroller, keys, isOrganizing, box !== undefined);
  useOrganizeEscape(isOrganizing);
  useEffect(() => closePicker, []); // the store outlives the view: the picker would open again on the way back (#973)
  const { focused, isExpanded } = useMonitorFocus();
  const expanded = isExpanded && !isOrganizing ? keys.find((key) => key === focused) : undefined;
  const columns = columnsFor(box?.width ?? 0, view.columns);
  const { cells, rows: panelRows } = packPanels(panels.map(({ size }) => size), columns);
  const pinCell = isOrganizing ? cellAfter(cells, columns) : undefined;
  const rows = pinCell === undefined ? panelRows : Math.max(panelRows, pinCell.row + 1);
  const isLone = columns === 1 || expanded !== undefined; // an expanded panel is the grid's one column
  const isWhole = box === undefined || expanded !== undefined; // nothing is out of sight behind an expanded panel (#966)
  const below = new Set(isWhole ? [] : keys.filter((_, i) => isBelow(cells[i], { rows, scrollTop: box.scrollTop, height: box.height })));
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <MonitorBar
        counts={pinnedCounts(activities, view, below)} columns={box === undefined ? view.columns : columns}
        fitting={box === undefined ? undefined : fittingColumns(box.width)} listed={byWorkspace(activities).flatMap((group) => group.activities.map(activityKey))}
      />
      <div
        ref={scroller} style={isEmpty ? undefined : expanded === undefined ? gridStyle(columns, rows) : gridStyle(1, 1)}
        className={`min-h-0 flex-1 overflow-y-auto ${isLone && !isEmpty ? 'overflow-x-auto' : 'overflow-x-hidden'} ${isEmpty ? 'flex items-center justify-center' : 'grid'}`}
      >
        {isEmpty && <MonitorEmpty filter={view.filter} activities={activities} onPicked={onPicked} />}
        {/* a first draw at the wrong column count would post a wrong size to every pty */}
        {box !== undefined && <Panels panels={panels} cells={cells} expanded={expanded} organize={isOrganizing ? organize : undefined} {...slot} />}
        {/* last, since the panels are found by their place among the scroller's children */}
        {box !== undefined && pinCell !== undefined && <PinCell activities={activities} cell={pinCell} onPicked={organize.onPicked} />}
      </div>
    </div>
  );
}

/** The monitor's centre (#963): mounted under every view, drawing nothing while hidden; the focus store's list stays as it was. Shown, the bar and
 * the filter's panels in their grid, or its empty state (#965). The command runs are read here, once for every panel, so the failures already seen
 * outlive a switch of view (#973). */
export function MonitorGrid({ isShown, sideTab: _sideTab, isSideOpen: _isSideOpen, syncs: _syncs, isSidebarOpen: _isSidebarOpen, ...slot }: MonitorSlotProps) {
  const commandRuns = useCommandRuns();
  return isShown ? <ShownGrid {...slot} commandRuns={commandRuns} /> : null;
}
