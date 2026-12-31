import { type ReactNode, useEffect } from 'react';
import type { Worker } from '../../../types';
import type { DockPanel } from '@/components/DockGroup';
import type { SideTab } from '@/components/FilesPanel';
import { MonitorGrid } from '@/components/monitor/MonitorGrid';
import { MonitorSide } from '@/components/monitor/MonitorSide';
import { MonitorSidebar } from '@/components/monitor/MonitorSidebar';
import { t } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { isSettingsClosed, onFixedKey, onShortcutKey } from '@/lib/dock-layout';
import { focusPanel, readMonitorFocus } from '@/lib/monitor-focus';
import { FILTER_SHORTCUTS, type MonitorFilter, updateMonitorView, withFilter } from '@/lib/monitor-view';
import { isInDialog } from '@/lib/shortcut-bindings';

/** What every slot of the monitor gets (#963), so a leaf fills its slot without touching the wiring. sideTab: the right sidebar's picked tab,
 * which MainDock holds. workers to showTask: what a MonitorPanel needs beyond its activity (#964). The rest of the state is in monitor-view.ts
 * and monitor-focus.ts. */
export interface MonitorSlotProps {
  isShown: boolean; activities: readonly Activity[]; sideTab: SideTab;
  workers: Worker[]; fontFamily: string; fileLinks: boolean; showTask(taskId: string): void;
}
export interface MonitorDock { panel: DockPanel; right: DockPanel; center: ReactNode }

// The digit picks the panel at that position of the grid. Not behind the Settings page, under which the dock stays mounted, nor behind a dialog
const accepts = (event: KeyboardEvent): boolean => isSettingsClosed() && !isInDialog(event.target);
function focusAt(index: number): void {
  const key = readMonitorFocus().inView.at(index);
  if (key !== undefined) focusPanel(key);
}
const showFilter = (filter: MonitorFilter): void => updateMonitorView((view) => withFilter(view, filter));

/** The monitor in the dock (#963), beside MainDock, which is at its line limit: the left column's panel, the right body while the view is shown,
 * and the centre, always mounted so its terminals can outlive a switch of view. */
export function useMonitorDock(props: MonitorSlotProps): MonitorDock {
  const { isShown } = props;
  // Here and not in the header's bar, which a benchmark run's Hive does not mount
  useEffect(() => (isShown ? onFixedKey('focusPanel', focusAt, accepts) : undefined), [isShown]);
  // Not refused in a text field: xterm's input is one (#965)
  useEffect(() => (isShown ? onShortcutKey(FILTER_SHORTCUTS, showFilter, accepts) : undefined), [isShown]);
  const title = t('dock.monitor');
  return {
    panel: { id: 'monitor', title, ownHeader: true, body: <MonitorSidebar {...props} /> },
    right: { id: 'detail', title, ownHeader: true, body: <MonitorSide {...props} /> },
    center: <MonitorGrid {...props} />,
  };
}
