import { type SyntheticEvent, useEffect, useRef } from 'react';
import { ariaKeyShortcut } from '../../../shortcuts';
import { barTitle } from '@/components/ActivityBar';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { usePanelActions } from '@/components/monitor/panel-actions';
import { SleepingBar } from '@/components/monitor/PanelBars';
import { PanelHead } from '@/components/monitor/PanelHead';
import { PanelSessions } from '@/components/monitor/PanelSessions';
import { PanelTerminal } from '@/components/monitor/PanelTerminal';
import type { PanelOrganize } from '@/components/monitor/use-organize-grid';
import type { CommandRuns } from '@/hooks/use-command-runs';
import { type Activity, activityKey } from '@/lib/activities';
import { focusPanel, followFocus, isDomFocusOnNothing, readMonitorFocus, useMonitorFocus } from '@/lib/monitor-focus';
import { type PanelChip, panelChips, panelStatus, shownChip } from '@/lib/monitor-panel';
import { type PanelSize, readIsOrganizing, updateMonitorView, useMonitorView, withShown } from '@/lib/monitor-view';
import { fixedKeyAt, isMac } from '@/lib/shortcut-bindings';
import { STATUS_BORDER, type TaskState } from '@/lib/status';

/** position: from 1, the grid's order, which its key goes by. commandRuns: every activity's (#973). organize: there only in organizar (#967). The
 * rest is what the slot hands every panel. */
export interface MonitorPanelProps extends Omit<MonitorSlotProps, 'isShown' | 'activities' | 'sideTab' | 'isSideOpen' | 'syncs' | 'isSidebarOpen'> {
  activity: Activity; position: number; isPinned: boolean; size: PanelSize; isExpanded: boolean; commandRuns: CommandRuns; organize?: PanelOrganize;
}

// Working and sleeping are the rest state: a border on each would leave none to notice
const BORDERED: readonly TaskState[] = ['waiting', 'approval', 'external', 'backoff'];
const RING = 'ring-2 ring-foreground/70';

// In organizar the frame says the panel is being arranged, and nothing of its status or focus (#967)
function frameOf(status: TaskState, isFocused: boolean, isOrganizing: boolean): string {
  if (isOrganizing) return 'border-dashed border-empty';
  return `${BORDERED.includes(status) ? STATUS_BORDER[status] : 'border-border'} ${isFocused ? RING : ''}`;
}

// A control acts, and the find field keeps the keyboard: a click there only moves the focus, which the DOM focus already did
const CONTROLS = 'button, a, input, [data-terminal-find]';
const isOnControl = (target: EventTarget): boolean => target instanceof Element && target.closest(CONTROLS) !== null;
// React also bubbles a portal's events here, such as the link confirm's
const isOwn = (event: SyntheticEvent<HTMLElement>): boolean => event.target instanceof Node && event.currentTarget.contains(event.target);

/** One activity in the monitor (#964): its title and status, its sessions, and the terminal of the one it shows, one more viewer of its pty. */
export function MonitorPanel({ activity, position, isPinned, size, isExpanded, commandRuns, organize, workers, fontFamily, fileLinks, showTask, approvalBar, ...openers }: MonitorPanelProps) {
  const key = activityKey(activity);
  const section = useRef<HTMLElement>(null);
  const stored = useMonitorView().shown[key];
  const isFocused = useMonitorFocus().focused === key;
  const isOrganizing = organize !== undefined;
  // Coming back to the monitor the user types at once; a field that has the keyboard keeps it, as does an open picker's, not mounted yet (#973)
  useEffect(() => {
    const { focused, isPicking } = readMonitorFocus();
    if (!readIsOrganizing() && focused === key && !isPicking && isDomFocusOnNothing()) focusPanel(key);
  }, [key]);
  const chips = panelChips(activity);
  const shown = shownChip(activity, chips, stored);
  const status = panelStatus(activity);
  const actions = usePanelActions({ activity, chip: shown, isFocused, section, ...openers });
  const sleepingBar = shown?.isAsleep ? <SleepingBar chip={shown} actions={actions} /> : null;
  const pick = (chip: PanelChip): void => {
    updateMonitorView((view) => withShown(view, key, chip.shown));
    focusPanel(key); // after the pick, so the request reaches the new terminal
  };
  const shortcut = isOrganizing ? undefined : fixedKeyAt('focusPanel', position - 1); // its key does nothing in organizar
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the pointer's way to the panel; the keyboard's are its position's key and Tab (#965)
    <section
      ref={section} aria-label={barTitle(activity)} aria-keyshortcuts={shortcut === undefined ? undefined : ariaKeyShortcut(shortcut, isMac())}
      onFocus={(event) => { if (isOwn(event)) followFocus(key); }}
      // The click and not the press, whose default action on the title would take the DOM focus away again
      onClick={(event) => { if (!isOrganizing && isOwn(event) && !isOnControl(event.target)) focusPanel(key); }}
      className={`@container flex min-h-0 min-w-0 flex-col rounded-lg border bg-card ${frameOf(status, isFocused, isOrganizing)}`}
    >
      <PanelHead activity={activity} workers={workers} position={position} isPinned={isPinned} isExpanded={isExpanded} size={size} actions={actions} organize={organize} />
      {/* always there, so entering organizar remounts no terminal; inert there, so no click, key or focus reaches one */}
      <div inert={isOrganizing} className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-[7px] not-last:rounded-b-none ${isOrganizing ? 'opacity-45' : ''}`}>
        <PanelSessions activity={activity} chips={chips} shown={shown} workers={workers} commandRuns={commandRuns} onPick={pick} />
        <PanelTerminal activity={activity} chip={shown} fontFamily={fontFamily} fileLinks={fileLinks} showTask={showTask} />
      </div>
      {activity.kind === 'task' && approvalBar !== undefined ? approvalBar(activity, sleepingBar) : sleepingBar}
      {actions.dialog}
    </section>
  );
}
