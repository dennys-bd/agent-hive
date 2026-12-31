import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { type Activity, activityKey } from '@/lib/activities';
import { panelChips, shownChip } from '@/lib/monitor-panel';
import { readMonitorView } from '@/lib/monitor-view';

/** A panel's activity in the activities view (#968), on the session the panel shows: detalhes' button and the panel's own actions (#966) call it. A session with no pty
 * left opens the activity alone; nothing is continued or woken here. */
export function openInActivities(activity: Activity, { openActivity, openRun }: Pick<MonitorSlotProps, 'openActivity' | 'openRun'>): void {
  const key = activityKey(activity);
  const chip = shownChip(activity, panelChips(activity), readMonitorView().shown[key]);
  if (chip?.ptyId === undefined) openActivity(key);
  else openRun(key, chip.ptyId);
}
