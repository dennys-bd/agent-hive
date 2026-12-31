import { type SyntheticEvent, useEffect } from 'react';
import { ariaKeyShortcut } from '../../../shortcuts';
import type { Worker } from '../../../types';
import { barTitle } from '@/components/ActivityBar';
import { PanelHead } from '@/components/monitor/PanelHead';
import { PanelSessions } from '@/components/monitor/PanelSessions';
import { PanelTerminal } from '@/components/monitor/PanelTerminal';
import { type Activity, activityKey } from '@/lib/activities';
import { focusPanel, followFocus, readMonitorFocus, useMonitorFocus } from '@/lib/monitor-focus';
import { type PanelChip, panelChips, panelStatus, shownChip } from '@/lib/monitor-panel';
import { updateMonitorView, useMonitorView, withShown } from '@/lib/monitor-view';
import { fixedKeyAt, isMac } from '@/lib/shortcut-bindings';
import { STATUS_BORDER, type TaskState } from '@/lib/status';

/** position: from 1, the grid's order, which its key goes by. showTask: a task reference's click in the terminal, the flow on that task. */
export interface MonitorPanelProps {
  activity: Activity; position: number; isPinned: boolean; workers: Worker[]; fontFamily: string; fileLinks: boolean; showTask(taskId: string): void;
}

// Working and sleeping are the rest state: a border on each would leave none to notice
const BORDERED: readonly TaskState[] = ['waiting', 'approval', 'external', 'backoff'];
const RING = 'ring-2 ring-foreground/70';

const isDomFocusOnNothing = (): boolean => document.activeElement === null || document.activeElement === document.body;

// A control acts, and the find field keeps the keyboard: a click there only moves the focus, which the DOM focus already did
const CONTROLS = 'button, a, input, [data-terminal-find]';
const isOnControl = (target: EventTarget): boolean => target instanceof Element && target.closest(CONTROLS) !== null;
// React also bubbles a portal's events here, such as the link confirm's
const isOwn = (event: SyntheticEvent<HTMLElement>): boolean => event.target instanceof Node && event.currentTarget.contains(event.target);

/** One activity in the monitor (#964): its title and status, its sessions, and the terminal of the one it shows, one more viewer of its pty. */
export function MonitorPanel({ activity, position, isPinned, workers, fontFamily, fileLinks, showTask }: MonitorPanelProps) {
  const key = activityKey(activity);
  const stored = useMonitorView().shown[key];
  const isFocused = useMonitorFocus().focused === key;
  // Coming back to the monitor the user types at once; a field that has the keyboard keeps it
  useEffect(() => {
    if (readMonitorFocus().focused === key && isDomFocusOnNothing()) focusPanel(key);
  }, [key]);
  const chips = panelChips(activity);
  const shown = shownChip(activity, chips, stored);
  const status = panelStatus(activity);
  const pick = (chip: PanelChip): void => {
    updateMonitorView((view) => withShown(view, key, chip.shown));
    focusPanel(key); // after the pick, so the request reaches the new terminal
  };
  const shortcut = fixedKeyAt('focusPanel', position - 1);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the pointer's way to the panel; the keyboard's are its position's key and Tab (#965)
    <section
      aria-label={barTitle(activity)} aria-keyshortcuts={shortcut === undefined ? undefined : ariaKeyShortcut(shortcut, isMac())}
      onFocus={(event) => { if (isOwn(event)) followFocus(key); }}
      // The click and not the press, whose default action on the title would take the DOM focus away again
      onClick={(event) => { if (isOwn(event) && !isOnControl(event.target)) focusPanel(key); }}
      className={`@container flex min-h-0 min-w-0 flex-col rounded-lg border bg-card ${BORDERED.includes(status) ? STATUS_BORDER[status] : 'border-border'} ${isFocused ? RING : ''}`}
    >
      <PanelHead activity={activity} workers={workers} position={position} isPinned={isPinned} />
      <PanelSessions activity={activity} chips={chips} shown={shown} workers={workers} onPick={pick} />
      <PanelTerminal activity={activity} chip={shown} fontFamily={fontFamily} fileLinks={fileLinks} showTask={showTask} />
    </section>
  );
}
