import { useEffect } from 'react';
import { windowTitle } from '@/components/ActivityBar';
import { ActivitySide } from '@/components/FilesPanel';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { MonitorDetails } from '@/components/monitor/MonitorDetails';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { useMonitorFocus } from '@/lib/monitor-focus';
import { takeSearchFocus, useSearchPane } from '@/lib/search-query';

// A ⌘⇧F pressed here has no field to focus: spent now, or it would take the keyboard from the panel that appears later
function NoPanel() {
  const { focusAt } = useSearchPane();
  // biome-ignore lint/correctness/useExhaustiveDependencies: focusAt is the trigger, a new request, not a value it uses
  useEffect(() => { takeSearchFocus(); }, [focusAt]);
  return <p className="px-3 py-2.5 text-muted-foreground text-xs">{t('monitor.side.none')}</p>;
}

interface FocusedSideProps extends Pick<MonitorSlotProps, 'sideTab' | 'workers' | 'openActivity' | 'openRun'> { activity: Activity }

function FocusedSide({ activity, sideTab, ...rest }: FocusedSideProps) {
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
  return (
    <section aria-label={t('dock.monitor')} className="flex min-h-0 flex-1 flex-col">
      {isSideOpen && activity === undefined && <NoPanel />}
      {/* Keyed: busca keeps the last results until the new answer, and a click would open their path in the wrong activity */}
      {isSideOpen && activity !== undefined && (
        <FocusedSide key={activityKey(activity)} activity={activity} sideTab={sideTab} workers={workers} openActivity={openActivity} openRun={openRun} />
      )}
    </section>
  );
}
