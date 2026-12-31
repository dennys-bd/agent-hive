import { type ReactNode, useEffect } from 'react';
import type { Worker } from '../../../types';
import type { DockPanel } from '@/components/DockGroup';
import type { SideTab } from '@/components/FilesPanel';
import { MonitorGrid } from '@/components/monitor/MonitorGrid';
import { MonitorSide } from '@/components/monitor/MonitorSide';
import { MonitorSidebar } from '@/components/monitor/MonitorSidebar';
import { acceptsMonitorKey } from '@/components/monitor/panel-actions';
import { useAutoPin } from '@/hooks/use-auto-pin';
import type { CenterOps } from '@/hooks/use-center-layouts';
import { t } from '@/i18n';
import type { Activity, TaskActivity } from '@/lib/activities';
import { onFixedKey, onShortcutKey } from '@/lib/dock-layout';
import { focusPanel, readMonitorFocus } from '@/lib/monitor-focus';
import { FILTER_SHORTCUTS, type MonitorFilter, updateMonitorView, withFilter } from '@/lib/monitor-view';

/** What every slot of the monitor gets (#963), so a leaf fills its slot without touching the wiring. sideTab: the right sidebar's picked tab,
 * which MainDock holds; isSideOpen: whether that sidebar shows (#968). workers to approvalBar: what a MonitorPanel needs beyond its activity (#964, #966). The rest of the state is in
 * monitor-view.ts and monitor-focus.ts. */
export interface MonitorSlotProps {
  isShown: boolean; activities: readonly Activity[]; sideTab: SideTab; isSideOpen: boolean;
  workers: Worker[]; fontFamily: string; fileLinks: boolean; showTask(taskId: string): void;
  openActivity(key: string): void; // the activities view on this activity
  openRun(key: string, ptyId: string): void; // on this run's tab, or its detached window
  ops: Pick<CenterOps, 'holdRun' | 'replaceRun' | 'releaseRun'>; // a continued session keeps its tab in activities
  approvalBar?(activity: TaskActivity, otherwise: ReactNode): ReactNode; // `otherwise` while there is no approval to answer; absent (a harness): `otherwise`
}
export interface MonitorDock { panel: DockPanel; right: DockPanel; center: ReactNode }

// The digit picks the panel at that position of the grid
function focusAt(index: number): void {
  const key = readMonitorFocus().inView.at(index);
  if (key !== undefined) focusPanel(key);
}
const showFilter = (filter: MonitorFilter): void => updateMonitorView((view) => withFilter(view, filter));

/** The monitor in the dock (#963), beside MainDock, which is at its line limit: the left column's panel, the right body while the view is shown,
 * and the centre, always mounted so its terminals can outlive a switch of view. */
export function useMonitorDock(props: MonitorSlotProps): MonitorDock {
  const { isShown, activities } = props;
  useAutoPin(activities);
  // Here and not in the header's bar, which a benchmark run's Hive does not mount
  useEffect(() => (isShown ? onFixedKey('focusPanel', focusAt, acceptsMonitorKey) : undefined), [isShown]);
  // Not refused in a text field: xterm's input is one (#965)
  useEffect(() => (isShown ? onShortcutKey(FILTER_SHORTCUTS, showFilter, acceptsMonitorKey) : undefined), [isShown]);
  const title = t('dock.monitor');
  return {
    panel: { id: 'monitor', title, ownHeader: true, body: <MonitorSidebar {...props} /> },
    right: { id: 'detail', title, ownHeader: true, body: <MonitorSide {...props} /> },
    center: <MonitorGrid {...props} />,
  };
}
