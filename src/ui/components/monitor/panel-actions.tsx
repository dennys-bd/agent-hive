// What a monitor's panel can do with its activity (#966): its menu, its sleeping bar and the focused panel's keys all call these.
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import type { LiveRun } from '../../../task-runs';
import type { OperationId } from '../../../types';
import { useConfirmLoss } from '@/components/AgentLossConfirm';
import { sleepTerminal } from '@/components/close-tab-notice';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { openInActivities } from '@/components/monitor/open-in-activities';
import { useSleep } from '@/components/sleep-notice';
import { continueSession, continueSleeping, wakeTerminal } from '@/components/sleeping-run';
import { type Activity, activityKey } from '@/lib/activities';
import { isSettingsClosed, onShortcutKey, swallowRepeats } from '@/lib/dock-layout';
import { focusPanel, followFocus, isDomFocusOnNothing, readMonitorFocus, setExpanded } from '@/lib/monitor-focus';
import type { PanelChip } from '@/lib/monitor-panel';
import { type ShownSession, updateMonitorView, useIsOrganizing, withShown } from '@/lib/monitor-view';
import { isInDialog } from '@/lib/shortcut-bindings';

/** section: the panel's own element, which tells a focus inside it from one the user took elsewhere. */
export interface PanelActionArgs extends Pick<MonitorSlotProps, 'openActivity' | 'openRun' | 'ops'> {
  activity: Activity; chip?: PanelChip; isFocused: boolean; section: RefObject<HTMLElement | null>;
}
export interface PanelActions {
  open(): void;
  toggleExpand(): void;
  sleep?(): void; // absent when the shown chip is not live
  wake?(): void; // continuar; absent when it is not asleep
  isWaking: boolean;
  dialog: ReactNode;
}

const isInMenu = (target: EventTarget | null): boolean => target instanceof Element && target.closest('[role="menu"]') !== null;
/** Whether a monitor's key acts: not behind the Settings page, under which the dock stays mounted, nor from inside a dialog or an open menu, whose
 * keys are their own. */
export const acceptsMonitorKey = (event: KeyboardEvent): boolean => isSettingsClosed() && !isInDialog(event.target) && !isInMenu(event.target);

type KeyAction = 'open' | 'toggleExpand' | 'sleep';
const PANEL_KEYS: ReadonlyArray<[KeyAction, OperationId]> = [['open', 'monitorOpen'], ['toggleExpand', 'monitorExpand'], ['sleep', 'monitorSleep']];

// The focus first, since the expansion follows it. Its request brings the keyboard and the grid's scroll back, whatever was pressed
function toggleExpand(key: string): void {
  const { focused, isExpanded } = readMonitorFocus();
  focusPanel(key);
  setExpanded(!(isExpanded && focused === key));
}

/** A continue under way, and the run its answer named. */
interface Waking { ptyId?: string }
// A run that ends before the page sees it live may leave no trace in the state, so the wait for it is bounded
const WAKE_WAIT_MS = 5000;
const isSame = (a: ShownSession | undefined, b: ShownSession): boolean => a?.ptyId === b.ptyId && a?.sessionId === b.sessionId;

// continuar. The pick is stored at the press, so another live session does not take the panel meanwhile, and again under the new pty. The keyboard
// is asked for once the run is there: the sleeping body would take an earlier request
function useWake({ activity, chip, section, ops }: PanelActionArgs): Pick<PanelActions, 'wake' | 'isWaking'> {
  const key = activityKey(activity);
  const [waking, setWaking] = useState<Waking>();
  const named = waking?.ptyId;
  const isBack = named !== undefined && activity.runs.some((run) => run.ptyId === named);
  useEffect(() => {
    if (!isBack) return;
    setWaking(undefined);
    const isHere = isDomFocusOnNothing() || section.current?.contains(document.activeElement) === true;
    if (isHere && readMonitorFocus().focused === key) focusPanel(key);
  }, [isBack, key, section]);
  useEffect(() => {
    if (named === undefined) return;
    const timer = setTimeout(() => setWaking(undefined), WAKE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [named]);
  const isWaking = waking !== undefined;
  if (chip === undefined || !chip.isAsleep) return { isWaking };
  const { run, shown } = chip;
  const { sessionId } = shown;
  const release = (): void => setWaking(undefined);
  const take = (ptyId: string): void => {
    const next = { ptyId, ...(sessionId === undefined ? {} : { sessionId }) };
    updateMonitorView((view) => (isSame(view.shown[key], shown) ? withShown(view, key, next) : view)); // not over a session picked since the press
    setWaking({ ptyId });
  };
  const start = (): void => {
    if (run?.kind === 'terminal') {
      void wakeTerminal(run.ptyId).then((answer) => { if (answer?.ptyId === undefined) release(); else setWaking({ ptyId: run.ptyId }); });
    } else if (run !== undefined) {
      continueSleeping(activity, run.ptyId, {
        holdRun: ops.holdRun,
        replaceRun: (from, to) => { ops.replaceRun(from, to); take(to); },
        releaseRun: (ptyId) => { ops.releaseRun(ptyId); release(); },
      });
    } else if (sessionId !== undefined) continueSession(activity, sessionId, (tab) => take(tab.ptyId), release);
  };
  const wake = (): void => {
    if (isWaking) return;
    followFocus(key); // the ⋯ of an unfocused panel, opened with the mouse, takes no focus by itself
    updateMonitorView((view) => withShown(view, key, shown));
    setWaking({});
    start();
  };
  return { wake, isWaking };
}

// Only the focused panel listens. A held key acts once, and what it does next never reaches a pty: opening puts another terminal under it
function usePanelShortcuts(actions: Pick<PanelActions, KeyAction>, isFocused: boolean): void {
  const latest = useRef(actions);
  useEffect(() => { latest.current = actions; });
  useEffect(() => (isFocused
    ? onShortcutKey(PANEL_KEYS, (which, isRepeat) => {
      if (isRepeat) return;
      latest.current[which]?.();
      if (which === 'open') swallowRepeats();
    }, acceptsMonitorKey)
    : undefined), [isFocused]);
}

/** The panel's actions (#966), on what it shows: `open` never continues a session, `sleep` touches no other run of the activity. The caller renders
 * `dialog`, the confirm of a terminal that runs an agent the Hive did not start. */
export function usePanelActions(args: PanelActionArgs): PanelActions {
  const { activity, chip, isFocused, openActivity, openRun } = args;
  const key = activityKey(activity);
  const sleepNow = useSleep(activity);
  const loss = useConfirmLoss(activity, () => focusPanel(key));
  const waking = useWake(args);
  const live = chip === undefined || chip.isAsleep ? undefined : activity.runs.find((run) => run.ptyId === chip.ptyId);
  // The pick is stored first: once the shown run sleeps, a panel with none turns to the next live one, which a second press would sleep too
  const sleep = (run: LiveRun, shown: ShownSession): void => {
    updateMonitorView((view) => withShown(view, key, shown));
    if (run.kind === 'terminal') sleepTerminal(run.ptyId, loss.confirm);
    else sleepNow.one(run);
  };
  const actions: PanelActions = {
    ...waking,
    open: () => openInActivities(activity, { openActivity, openRun }),
    toggleExpand: () => toggleExpand(key),
    ...(live === undefined || chip === undefined ? {} : { sleep: () => sleep(live, chip.shown) }),
    dialog: loss.dialog,
  };
  const isOrganizing = useIsOrganizing();
  usePanelShortcuts(actions, isFocused && !isOrganizing); // none of them in organizar (#967)
  return actions;
}
