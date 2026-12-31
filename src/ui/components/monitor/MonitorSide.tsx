import { useEffect, useLayoutEffect, useRef } from 'react';
import { windowTitle } from '@/components/ActivityBar';
import { ActivitySide } from '@/components/FilesPanel';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { MonitorDetails } from '@/components/monitor/MonitorDetails';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { useMonitorFocus } from '@/lib/monitor-focus';
import { SEARCH_PANE_ATTR } from '@/lib/search-keys';
import { openSearch, setSearchPane, takeSearchFocus, useSearchPane } from '@/lib/search-query';

// A ⌘⇧F pressed here has no field to focus: spent now, or it would take the keyboard from the panel that appears later
function NoPanel() {
  const { focusAt } = useSearchPane();
  // biome-ignore lint/correctness/useExhaustiveDependencies: focusAt is the trigger, a new request, not a value it uses
  useEffect(() => { takeSearchFocus(); }, [focusAt]);
  return <p className="px-3 py-2.5 text-muted-foreground text-xs">{t('monitor.side.none')}</p>;
}

// The query field alone: what is typed in the replace field must not land in the query
const isTypingQuery = (): boolean => document.activeElement !== null && document.activeElement === document.querySelector(`[${SEARCH_PANE_ATTR}] input`);

/** What busca needs when the side moves to another activity by itself, since the panel left the grid or its activity went away. The replace field
 * closes: its buttons write with no confirm, and the click was aimed at the other worktree. The next side's query field takes the keyboard when the
 * user was typing in this one's, which goes with the side. Nothing when the user picked the panel. isSettling: the activity is gone and the grid has
 * not moved the focus yet. Returns what a side calls as it goes. */
function useUnaskedMove(shown: string | undefined, isSettling: boolean): () => void {
  const { keysRequest, inView } = useMonitorFocus();
  const wasTyping = useRef(false);
  const last = useRef({ shown, keysRequest, inView });
  useLayoutEffect(() => {
    if (isSettling) return;
    const isTyping = wasTyping.current;
    wasTyping.current = false;
    if (shown === undefined) return; // closed or no panel: the next one is still told from the last one shown
    const before = last.current;
    last.current = { shown, keysRequest, inView };
    const isUnasked = before.keysRequest === keysRequest && before.inView !== inView; // a click or Tab into a panel moves the focus alone
    if (before.shown === undefined || before.shown === shown || !isUnasked) return;
    setSearchPane({ isReplaceOpen: false });
    if (isTyping) openSearch({ isReplace: false });
  }, [shown, keysRequest, inView, isSettling]);
  return () => { wasTyping.current = isTypingQuery(); };
}

interface FocusedSideProps extends Pick<MonitorSlotProps, 'sideTab' | 'workers' | 'openActivity' | 'openRun'> { activity: Activity; onLeave(): void }

function FocusedSide({ activity, sideTab, onLeave, ...rest }: FocusedSideProps) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: on unmount alone, before the field leaves the page; onLeave only writes a ref
  useLayoutEffect(() => onLeave, []);
  const isDetails = sideTab === 'details';
  return (
    <ActivitySide
      target={activity} tab={sideTab} isShown
      from={isDetails ? t('monitor.side.from') : t('monitor.side.fromName', { name: windowTitle(activity) })}
      details={isDetails ? <MonitorDetails activity={activity} {...rest} /> : undefined}
    />
  );
}

/** The monitor's right sidebar (#968): the activities view's own, for the focused panel's activity. A closed side keeps its body mounted, so it
 * draws nothing then, or it would hold the tree's lease and search unseen. */
export function MonitorSide({ activities, sideTab, isSideOpen, workers, openActivity, openRun }: MonitorSlotProps) {
  const { focused } = useMonitorFocus();
  const activity = activities.find((one) => activityKey(one) === focused);
  const isSettling = isSideOpen && focused !== undefined && activity === undefined;
  const onLeave = useUnaskedMove(isSideOpen && activity !== undefined ? activityKey(activity) : undefined, isSettling);
  return (
    <section aria-label={t('dock.monitor')} className="flex min-h-0 flex-1 flex-col">
      {isSideOpen && activity === undefined && <NoPanel />}
      {/* Keyed: busca keeps the last results until the new answer, and a click would open their path in the wrong activity */}
      {isSideOpen && activity !== undefined && (
        <FocusedSide key={activityKey(activity)} activity={activity} sideTab={sideTab} workers={workers} openActivity={openActivity} openRun={openRun} onLeave={onLeave} />
      )}
    </section>
  );
}
