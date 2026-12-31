// The drag of a panel by its handle (#967), by pointer capture as tab-drag.ts's list. In two dimensions a midpoint along one axis says nothing, so the
// target is read from the panel under the pointer. The panels never move while it drags: a move would lose the capture and refit every terminal.
import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useState } from 'react';
import { inside, isNoOpTarget, type PointerAt, type TabTarget } from '@/components/tab-drag';
import type { DropTarget } from '@/lib/monitor-organize';

/** One panel's key and its own live getBoundingClientRect. */
export interface PanelBox { key: string; rect: DOMRect }

/** Where letting go at `at` lands: a panel's left half is before it, its right half before the next one, or the end; over the "fixar atividade" cell,
 * the end; elsewhere nowhere. */
export function dropTargetAt(panels: readonly PanelBox[], cell: DOMRect | undefined, at: PointerAt): TabTarget | undefined {
  const over = panels.findIndex(({ rect }) => inside(rect, at));
  if (over < 0) return cell !== undefined && inside(cell, at) ? 'end' : undefined;
  const { rect } = panels[over];
  const isLeft = at.clientX < (rect.left + rect.right) / 2;
  return panels.at(isLeft ? over : over + 1)?.key ?? 'end';
}

// Read fresh from the scroller's children, the panels in order and then the cell. Outside the scroller a panel scrolled out of sight is no target
function targetIn(scroller: Element | null, keys: readonly string[], dragged: string, at: PointerAt): TabTarget | undefined {
  if (scroller === null || !inside(scroller.getBoundingClientRect(), at)) return undefined;
  const rects = [...scroller.children].map((child) => child.getBoundingClientRect());
  const target = dropTargetAt(keys.map((key, i) => ({ key, rect: rects[i] })), rects.at(keys.length), at);
  return target === undefined || isNoOpTarget(target, dragged, keys) ? undefined : target;
}

type HandlePointer = ReactPointerEvent<HTMLButtonElement>;
export interface HandleDrag {
  onPointerDown(event: HandlePointer): void; onPointerMove(event: HandlePointer): void; onPointerUp(event: HandlePointer): void;
  onPointerCancel(): void; onLostPointerCapture(): void;
}
interface DragArgs { scroller: RefObject<HTMLDivElement | null>; keys: readonly string[]; isOn: boolean; onDrop(key: string, target: DropTarget): void }

const PRIMARY_BUTTON = 0;

/** target: where the line goes. isOn: the mode's. The release reads the target from its own event, so the move matches the pointer. */
export function useOrganizeDrag({ scroller, keys, isOn, onDrop }: DragArgs): { target?: TabTarget; handlers(key: string): HandleDrag } {
  const [dragged, setDragged] = useState<string>();
  const [target, setTarget] = useState<TabTarget>();
  // The mode or the panel may go with the pointer still down, and a handle that is gone hears no release
  const isDragging = isOn && dragged !== undefined && keys.includes(dragged);
  const clear = (): void => {
    setDragged(undefined);
    setTarget(undefined);
  };
  useEffect(() => {
    const end = (): void => {
      setDragged(undefined);
      setTarget(undefined);
    };
    if (!isDragging) {
      end();
      return undefined;
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); // this Escape is the drag's: the mode stays
      end();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isDragging]);
  const handlers = (key: string): HandleDrag => ({
    onPointerDown: (event) => {
      if (event.button !== PRIMARY_BUTTON) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragged(key);
    },
    onPointerMove: (event) => { if (dragged === key) setTarget(targetIn(scroller.current, keys, key, event)); },
    onPointerUp: (event) => {
      if (dragged !== key) return;
      clear();
      const landing = targetIn(scroller.current, keys, key, event);
      if (landing !== undefined) onDrop(key, landing === 'end' ? 'end' : { before: landing });
    },
    onPointerCancel: clear,
    onLostPointerCapture: clear,
  });
  return { target: isDragging ? target : undefined, handlers };
}
