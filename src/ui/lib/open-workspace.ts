// The workspace the page was asked to open (#1400), kept until the state lists it: a new one is saved before the state's next broadcast; the session
// it was asked to open (#1410). And whether an open Settings page would lose something by closing. Module state: the host that asks sits outside the dashboard.
import { useSyncExternalStore } from 'react';
import type { SessionTarget } from './proposal-session.js';

let asked: string | undefined;
let isHeld: () => boolean = () => false;
const views = new Set<() => void>();
const set = (name: string | undefined): void => {
  asked = name;
  for (const view of views) view();
};
const subscribe = (view: () => void): (() => void) => {
  views.add(view);
  return () => { views.delete(view); };
};

export const askForWorkspace = (name: string): void => set(name);
export const clearAskedWorkspace = (): void => set(undefined);
export const useAskedWorkspace = (): string | undefined => useSyncExternalStore(subscribe, () => asked);

let target: SessionTarget | undefined;
const setTarget = (next: SessionTarget | undefined): void => {
  target = next;
  for (const view of views) view();
};
/** The session the page was asked to open, from Settings (#1410): the dashboard under it opens it once. */
export const askForSession = (next: SessionTarget): void => setTarget(next);
export const clearAskedSession = (): void => setTarget(undefined);
export const useAskedTarget = (): SessionTarget | undefined => useSyncExternalStore(subscribe, () => target);

/** The open Settings page says whether it has something unsaved; the answer takes it back. */
export function holdSettings(next: () => boolean): () => void {
  isHeld = next;
  return () => { if (isHeld === next) isHeld = () => false; };
}
export const isSettingsHeld = (): boolean => isHeld();
