// Which of the monitor's panels has the focus (#963), in memory for the window's life and never stored: always one in view, none only with no panel
// in view. The list outlives a switch of view, so the focus is where it was on the way back; a reader outside the monitor's slots checks that the
// monitor is the shown view.
import { useSyncExternalStore } from 'react';

/** inView: the panels' activityKeys in the grid's order. */
export interface MonitorFocus { inView: readonly string[]; focused?: string; isExpanded: boolean }

const NONE: MonitorFocus = { inView: [], isExpanded: false };
let current: MonitorFocus = NONE;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
function set(next: MonitorFocus): void {
  current = next;
  for (const listener of listeners) listener();
}

/** The grid's list, its only writer. The focus settles here, on the write, so undoing a filter does not make it jump back. */
export function setPanelsInView(keys: readonly string[]): void {
  if (keys.length === current.inView.length && keys.every((key, i) => key === current.inView[i])) return;
  const isKept = current.focused !== undefined && keys.includes(current.focused);
  set({ inView: [...keys], focused: isKept ? current.focused : keys.at(0), isExpanded: isKept && current.isExpanded });
}

/** The expansion stays as it is: it follows the focus. A panel out of view cannot take it. */
export function focusPanel(key: string): void {
  if (key === current.focused || !current.inView.includes(key)) return;
  set({ ...current, focused: key });
}

export function setExpanded(isOn: boolean): void {
  const isExpanded = isOn && current.focused !== undefined;
  if (isExpanded !== current.isExpanded) set({ ...current, isExpanded });
}

export const readMonitorFocus = (): MonitorFocus => current;
export const useMonitorFocus = (): MonitorFocus => useSyncExternalStore(subscribe, readMonitorFocus);

/** Tests only: no panel in view. */
export function resetMonitorFocus(): void {
  current = NONE;
}
