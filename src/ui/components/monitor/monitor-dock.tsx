import { type ReactNode, useEffect } from 'react';
import type { State, Worker } from '../../../types';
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
import {
  cancelOrganizing, FILTER_SHORTCUTS, finishOrganizing, type MonitorFilter, readIsOrganizing, startOrganizing, updateMonitorView, useIsOrganizing, withFilter,
} from '@/lib/monitor-view';

/** What every slot of the monitor gets (#963), so a leaf fills its slot without touching the wiring. sideTab: the right sidebar's picked tab,
 * which MainDock holds; isSideOpen: whether that sidebar shows (#968). workers to approvalBar: what a MonitorPanel needs beyond its activity (#964, #966). The rest of the state is in
 * monitor-view.ts and monitor-focus.ts. */
export interface MonitorSlotProps {
  isShown: boolean; activities: readonly Activity[]; sideTab: SideTab; isSideOpen: boolean;
  syncs?: State['syncs']; isSidebarOpen: boolean; // #984: each source's last poll; whether the left sidebar shows, which isShown does not say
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
// ⌘⇧O (#967). A held key would go in and out
function toggleOrganizing(_isOn: true, isRepeat: boolean): void {
  if (isRepeat) return;
  if (readIsOrganizing()) finishOrganizing();
  else startOrganizing();
}

/** The monitor in the dock (#963), beside MainDock, which is at its line limit: the left column's panel, the right body while the view is shown,
 * and the centre, always mounted so its terminals can outlive a switch of view. */
export function useMonitorDock(props: MonitorSlotProps): MonitorDock {
  const { isShown, activities } = props;
  useAutoPin(activities);
  // Not bound at all in organizar (#967), where refusing the key would not do: an operation run from the search asks no `accepts`
  const hasKeys = useIsOrganizing() ? false : isShown;
  // Here and not in the header's bar, which a benchmark run's Hive does not mount
  useEffect(() => (hasKeys ? onFixedKey('focusPanel', focusAt, acceptsMonitorKey) : undefined), [hasKeys]);
  // Not refused in a text field: xterm's input is one (#965)
  useEffect(() => (hasKeys ? onShortcutKey(FILTER_SHORTCUTS, showFilter, acceptsMonitorKey) : undefined), [hasKeys]);
  useEffect(() => (isShown ? onShortcutKey([[true, 'monitorOrganize']], toggleOrganizing, acceptsMonitorKey) : undefined), [isShown]);
  // Only concluir keeps the draft: leaving the view is esc
  useEffect(() => (isShown ? cancelOrganizing : undefined), [isShown]);
  const title = t('dock.monitor');
  return {
    panel: { id: 'monitor', title, ownHeader: true, body: <MonitorSidebar {...props} /> },
    right: { id: 'detail', title, ownHeader: true, body: <MonitorSide {...props} /> },
    center: <MonitorGrid {...props} />,
  };
}
