// What the monitor's grid does in organizar (#967): moves and unpins its panels, and keeps the keyboard on a handle while the terminals are inert.
import { type RefObject, useEffect, useRef } from 'react';
import { focusPanel, readMonitorFocus, setExpanded } from '@/lib/monitor-focus';
import { type DropTarget, movePin, stepTarget } from '@/lib/monitor-organize';
import { updateMonitorView, withLayout, withoutPin } from '@/lib/monitor-view';

/** One panel's part in the mode. total: how many panels there are. */
export interface PanelOrganize { total: number; move(step: -1 | 1): void; unpin(): void }
/** onPicked: what "fixar atividade" calls with the key it pinned. */
export interface OrganizeGrid { panel(key: string): PanelOrganize; onPicked(key: string): void }

// Whose handle gets the keyboard on the next draw: a panel's, the one now at a place, or the focused panel's
type Want = { key: string } | { at: number } | 'focused';

/** The scroller's child to focus; undefined while the panel is not drawn. With no panel, 0 is the cell. */
function placeOf(want: Want, keys: readonly string[]): number | undefined {
  if (want === 'focused') return Math.max(0, keys.indexOf(readMonitorFocus().focused ?? ''));
  if ('at' in want) return Math.max(0, Math.min(want.at, keys.length - 1));
  const at = keys.indexOf(want.key);
  return at < 0 ? undefined : at;
}

// The scroller's children are the panels in order, then the cell
function focusItem(scroller: Element | null, at: number): void {
  const item = scroller?.children.item(at);
  item?.querySelector<HTMLElement>('[data-organize-focus]')?.focus({ preventScroll: true });
  item?.scrollIntoView({ block: 'nearest' });
}

// Asked before the write and granted after the draw it causes: React moves the panels' elements, and a moved one loses the focus
function useHandleFocus(scroller: RefObject<HTMLDivElement | null>, keys: readonly string[], isOrganizing: boolean, isDrawn: boolean): (want: Want) => void {
  const wanted = useRef<Want>(undefined);
  const wasOrganizing = useRef(false);
  useEffect(() => {
    if (isOrganizing === wasOrganizing.current) return;
    wasOrganizing.current = isOrganizing;
    if (isOrganizing) {
      setExpanded(false);
      wanted.current = 'focused';
      return;
    }
    wanted.current = undefined;
    const { focused } = readMonitorFocus();
    if (focused !== undefined) focusPanel(focused); // `inert` is off by now, so its terminal takes the keyboard
  }, [isOrganizing]);
  useEffect(() => {
    if (!isDrawn || wanted.current === undefined) return;
    const at = placeOf(wanted.current, keys);
    if (at === undefined) return;
    wanted.current = undefined;
    focusItem(scroller.current, at);
  });
  return (want) => { wanted.current = want; };
}

/** keys: the panels drawn, in order. isDrawn: the grid was measured, so they are on the page. Called after the hook that publishes them to the focus
 * store, whose focused panel this reads. */
export function useOrganizeGrid(scroller: RefObject<HTMLDivElement | null>, keys: readonly string[], isOrganizing: boolean, isDrawn: boolean): OrganizeGrid {
  const want = useHandleFocus(scroller, keys, isOrganizing, isDrawn);
  const place = (key: string, target: DropTarget): void => {
    want({ key });
    updateMonitorView((view) => withLayout(view, movePin(view.pins, key, target), view.columns));
  };
  const panel = (key: string): PanelOrganize => ({
    total: keys.length,
    move: (step) => {
      const target = stepTarget(keys, key, step);
      if (target !== undefined) place(key, target);
    },
    unpin: () => {
      want({ at: keys.indexOf(key) });
      updateMonitorView((view) => withoutPin(view, key));
    },
  });
  return { panel, onPicked: (key) => want({ key }) };
}
