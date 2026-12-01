// The report dialog's open state (#736, decision 3): module state, as use-decomposition-write.ts, since an error toast fires from a hook or a
// plain module with no React tree to pass a callback through. Each window has its own store and hosts its own dialog.
import { useSyncExternalStore } from 'react';

/** What an error toast opens the dialog with (decision 1): its title and description, unmasked, and when it fired (HH:MM:SS). The dialog
 * shows them only as POST /report answers them, masked (decision 4). */
export interface ReportPrefill { title: string; description: string; at: string }
/** An open dialog; key grows on every open, so the dialog remounts and keeps nothing from the last one (decision 14). */
export interface OpenReport { key: number; prefill?: ReportPrefill }

let current: OpenReport | undefined;
let opened = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const notify = (): void => { for (const listener of listeners) listener(); };

/** Opens the dialog, blank or from a toast's prefill; an open one starts over. */
export function openReport(prefill?: ReportPrefill): void {
  opened += 1;
  current = { key: opened, ...(prefill === undefined ? {} : { prefill }) };
  notify();
}

export function closeReport(): void {
  current = undefined;
  notify();
}

export const readOpenReport = (): OpenReport | undefined => current;
export const useOpenReport = (): OpenReport | undefined => useSyncExternalStore(subscribe, readOpenReport);

/** Tests only: no dialog open. */
export function resetReport(): void {
  current = undefined;
}
