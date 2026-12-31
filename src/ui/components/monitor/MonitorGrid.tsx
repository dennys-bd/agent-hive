import { type RefObject, useEffect, useRef, useState } from 'react';
import { MonitorBar } from '@/components/monitor/MonitorBar';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { MonitorEmpty } from '@/components/monitor/MonitorEmpty';
import { MonitorPanel } from '@/components/monitor/MonitorPanel';
import type { Activity } from '@/lib/activities';
import { focusPanel, readMonitorFocus, setPanelsInView, useMonitorFocus } from '@/lib/monitor-focus';
import {
  columnsFor, GAP, type GridPanel, isBelow, matchingPanels, MAX_SHARED_ROWS, MIN_PANEL, type PackedGrid, packPanels, pinnedCounts, ROW_HEIGHT, settleOrder, SIDE_PADDING,
} from '@/lib/monitor-grid';
import { type MonitorFilter, type MonitorView, useMonitorView } from '@/lib/monitor-view';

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

const isDomFocusOnNothing = (): boolean => document.activeElement === null || document.activeElement === document.body;

// The drawn order goes to the focus store, whose only writer this is. A passive effect, after the panels' own on mount: a panel that arrives as the
// focused one leaves would find itself focused there and take the user's typing (#964). Returns what a pick calls: its panel gets the keyboard
// once it is in view, since the pick takes the picker away with the empty state
function usePanelsInView(keys: readonly string[], isReady: boolean): (key: string) => void {
  const picked = useRef<string>(undefined);
  const hasPublished = useRef(false);
  useEffect(() => {
    if (!isReady) return;
    setPanelsInView(keys);
    const { focused } = readMonitorFocus();
    const isFirst = !hasPublished.current;
    hasPublished.current = true;
    if (picked.current !== undefined && keys.includes(picked.current)) {
      focusPanel(picked.current);
      picked.current = undefined;
    } else if (isFirst && focused !== undefined && isDomFocusOnNothing()) focusPanel(focused); // the store was empty when the panels mounted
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

interface PanelsProps extends Pick<MonitorSlotProps, 'workers' | 'fontFamily' | 'fileLinks' | 'showTask'> { panels: readonly GridPanel[]; cells: PackedGrid['cells'] }

// Keyed by activity, never by filter: a panel two filters show keeps its terminal
const Panels = ({ panels, cells, ...rest }: PanelsProps) => panels.map(({ key, activity, isPinned }, i) => (
  <div
    key={key} className="grid min-h-0 min-w-0 scroll-m-3"
    style={{ gridColumn: `${cells[i].column + 1} / span ${cells[i].columns}`, gridRow: `${cells[i].row + 1} / span ${cells[i].rows}` }}
  >
    <MonitorPanel activity={activity} position={i + 1} isPinned={isPinned} {...rest} />
  </div>
));

// columnsFor drops a column before a panel goes under MIN_PANEL, so only a lone one can be short of room (#968). More of them take no minimum: the
// measured width is rounded, and a fraction of a pixel would show a scrollbar
const trackOf = (columns: number): string => (columns === 1 ? `minmax(${MIN_PANEL}px, 1fr)` : 'minmax(0, 1fr)');
const gridStyle = (columns: number, rows: number) => ({
  gap: GAP, padding: `${GAP}px ${SIDE_PADDING}px`, gridTemplateColumns: `repeat(${columns}, ${trackOf(columns)})`,
  gridTemplateRows: `repeat(${rows}, ${rows > MAX_SHARED_ROWS ? `${ROW_HEIGHT}px` : 'minmax(0, 1fr)'})`,
});

// Mounted only while the monitor shows, so coming back settles the order again
function ShownGrid({ activities, workers, fontFamily, fileLinks, showTask }: MonitorSlotProps) {
  const view = useMonitorView();
  const panels = useSettledPanels(activities, view);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useScrollBox(scroller);
  const isEmpty = panels.length === 0;
  const keys = panels.map(({ key }) => key);
  // Before the first measure the store keeps its list: an empty one would lose the focus it holds
  const onPicked = usePanelsInView(keys, isEmpty || box !== undefined);
  useFocusedInSight(scroller, keys);
  const columns = columnsFor(box?.width ?? 0, view.columns);
  const { cells, rows } = packPanels(panels.map(({ size }) => size), columns);
  const below = new Set(box === undefined ? [] : keys.filter((_, i) => isBelow(cells[i], { rows, scrollTop: box.scrollTop, height: box.height })));
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <MonitorBar counts={pinnedCounts(activities, view, below)} />
      <div
        ref={scroller} style={isEmpty ? undefined : gridStyle(columns, rows)}
        className={`min-h-0 flex-1 overflow-y-auto ${columns === 1 && !isEmpty ? 'overflow-x-auto' : 'overflow-x-hidden'} ${isEmpty ? 'flex items-center justify-center' : 'grid'}`}
      >
        {isEmpty && <MonitorEmpty filter={view.filter} activities={activities} onPicked={onPicked} />}
        {/* a first draw at the wrong column count would post a wrong size to every pty */}
        {box !== undefined && <Panels panels={panels} cells={cells} workers={workers} fontFamily={fontFamily} fileLinks={fileLinks} showTask={showTask} />}
      </div>
    </div>
  );
}

/** The monitor's centre (#963): mounted under every view, drawing nothing while hidden; the focus store's list stays as it was. Shown, the bar and
 * the filter's panels in their grid, or its empty state (#965). */
export function MonitorGrid(props: MonitorSlotProps) {
  return props.isShown ? <ShownGrid {...props} /> : null;
}
