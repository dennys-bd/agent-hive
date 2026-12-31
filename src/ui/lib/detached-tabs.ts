// Which tabs are out in this main window's detached windows (#964): a monitor's panel must not open a second xterm on a pty another window
// shows. One store for the page, since the preload keeps a single listener. Main only says that the list changed; the page asks for it.
import { useSyncExternalStore } from 'react';
import { type MovedTab, runsOf } from '../../tab-carry.js';

const NO_TABS: readonly MovedTab[] = [];
let tabs: readonly MovedTab[] | undefined; // undefined until the first answer
let lastAsk = 0;
let unsubscribe: (() => void) | undefined;
const listeners = new Set<() => void>();

// Of two asks in flight only the later one's answer counts: an older list must not bring back a tab that left
function land(ask: number, next: readonly MovedTab[]): void {
  if (ask !== lastAsk) return;
  tabs = next;
  for (const listener of listeners) listener();
}

/** Asks main again (#964): at each signal, and when "show window" finds no window. */
export function refreshDetachedTabs(): void {
  lastAsk += 1;
  const ask = lastAsk;
  const bridge = window.hive;
  // A plain browser, or an app older than the page: no tab is known to be out, so a panel still attaches
  if (bridge?.onDetachedChanged === undefined) {
    land(ask, NO_TABS);
    return;
  }
  bridge.detachedTabs().then(
    (next) => land(ask, next),
    () => land(ask, NO_TABS), // a benchmark run's window: main refuses it, and it detaches nothing
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    unsubscribe = window.hive?.onDetachedChanged?.(refreshDetachedTabs);
    refreshDetachedTabs();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    unsubscribe?.();
    unsubscribe = undefined;
    tabs = undefined; // no signal reaches a page with no reader: the next one asks afresh
    lastAsk += 1; // and an answer still in flight lands nowhere
  };
}

const read = (): readonly MovedTab[] | undefined => tabs;

/** The tabs out in detached windows; undefined until main answered. */
export const useDetachedTabs = (): readonly MovedTab[] | undefined => useSyncExternalStore(subscribe, read);

/** Whether a detached window shows the activity's `ptyId`, in a tab of its own or as a pane of a split one (#641). */
export const isDetached = (list: readonly MovedTab[], activity: string, ptyId: string): boolean =>
  list.some((tab) => tab.activity === activity && runsOf(tab.ref).includes(ptyId));
