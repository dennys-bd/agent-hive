// Which of the monitor's panels has the focus (#963), in memory for the window's life and never stored: always one in view, none only with no panel
// in view. The list outlives a switch of view, so the focus is where it was on the way back; a reader outside the monitor's slots checks that the
// monitor is the shown view.
import { useSyncExternalStore } from 'react';
import { readIsOrganizing } from './monitor-view.js';

/** inView: the panels' activityKeys in the grid's order. keysRequest: grows each time the user asks for a panel (#964), so the panel's terminal
 * takes the keyboard then and never on a focus that moved by itself. isPicking: the focused panel's command picker is open (#973); it closes with
 * a focus that moves. */
export interface MonitorFocus { inView: readonly string[]; focused?: string; isExpanded: boolean; isPicking: boolean; keysRequest: number }

const NONE: MonitorFocus = { inView: [], isExpanded: false, isPicking: false, keysRequest: 0 };
let current: MonitorFocus = NONE;
let isRequested = false; // the last request is still to be taken
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
function set(next: MonitorFocus): void {
  current = next;
  for (const listener of listeners) listener();
}

/** The grid's list, its only writer. The focus settles here, on the write, so undoing a filter does not make it jump back. A focus that moves
 * here was not asked for: a request not taken yet goes with the panel that left (#964). */
export function setPanelsInView(keys: readonly string[]): void {
  if (keys.length === current.inView.length && keys.every((key, i) => key === current.inView[i])) return;
  const isKept = current.focused !== undefined && keys.includes(current.focused);
  if (!isKept) isRequested = false;
  set({ ...current, inView: [...keys], focused: isKept ? current.focused : keys.at(0), isExpanded: isKept && current.isExpanded, isPicking: isKept && current.isPicking });
}

/** The user asks for a panel: the focus, and the keyboard with it, also on the panel already focused, so its key brings the keyboard back from a
 * sidebar (#964). The expansion stays as it is: it follows the focus. A panel out of view cannot take it. */
export function focusPanel(key: string): void {
  if (!current.inView.includes(key)) return;
  isRequested = true;
  set({ ...current, focused: key, isPicking: current.isPicking && key === current.focused, keysRequest: current.keysRequest + 1 });
}

/** The DOM focus entered this panel by itself (#965): Tab into a chip, a mousedown on its terminal. No request, and one not taken yet goes: the
 * terminal would take it and pull the user off what they just reached. */
export function followFocus(key: string): void {
  if (key === current.focused || !current.inView.includes(key)) return;
  isRequested = false;
  set({ ...current, focused: key, isPicking: false });
}

/** True once per request, for the focused panel (#964): whoever gets it takes the DOM focus. */
export function takeKeys(key: string): boolean {
  if (!isRequested || key !== current.focused) return false;
  isRequested = false;
  return true;
}

export function setExpanded(isOn: boolean): void {
  const isExpanded = isOn && current.focused !== undefined;
  if (isExpanded !== current.isExpanded) set({ ...current, isExpanded });
}

/** Opens a panel's command picker (#973), focusing the panel. No request for the keyboard, and one not taken yet goes: the picker's field takes it.
 * None in organizar (#967), whose panels draw no ⋯ to anchor it: it would open by itself on the way out. */
export function openPicker(key: string): void {
  if (readIsOrganizing() || !current.inView.includes(key)) return;
  isRequested = false;
  set({ ...current, focused: key, isPicking: true });
}

export function closePicker(): void {
  if (current.isPicking) set({ ...current, isPicking: false });
}

export const readMonitorFocus = (): MonitorFocus => current;
export const useMonitorFocus = (): MonitorFocus => useSyncExternalStore(subscribe, readMonitorFocus);

/** Whether nothing on the page has the keyboard, so a panel may take it without pulling the user off a field. */
export const isDomFocusOnNothing = (): boolean => document.activeElement === null || document.activeElement === document.body;

/** Tests only: no panel in view. */
export function resetMonitorFocus(): void {
  current = NONE;
  isRequested = false;
}
