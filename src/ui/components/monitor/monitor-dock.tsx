import type { ReactNode } from 'react';
import type { DockPanel } from '@/components/DockGroup';
import type { SideTab } from '@/components/FilesPanel';
import { MonitorGrid } from '@/components/monitor/MonitorGrid';
import { MonitorSide } from '@/components/monitor/MonitorSide';
import { MonitorSidebar } from '@/components/monitor/MonitorSidebar';
import { t } from '@/i18n';
import type { Activity } from '@/lib/activities';

/** What every slot of the monitor gets (#963), so a leaf fills its slot without touching the wiring. sideTab: the right sidebar's picked tab,
 * which MainDock holds. The rest of the state is in monitor-view.ts and monitor-focus.ts. */
export interface MonitorSlotProps { isShown: boolean; activities: readonly Activity[]; sideTab: SideTab }
export interface MonitorDock { panel: DockPanel; right: DockPanel; center: ReactNode }

/** The monitor in the dock (#963), beside MainDock, which is at its line limit: the left column's panel, the right body while the view is shown,
 * and the centre, always mounted so its terminals can outlive a switch of view. */
export function useMonitorDock(props: MonitorSlotProps): MonitorDock {
  const title = t('dock.monitor');
  return {
    panel: { id: 'monitor', title, ownHeader: true, body: <MonitorSidebar {...props} /> },
    right: { id: 'detail', title, ownHeader: true, body: <MonitorSide {...props} /> },
    center: <MonitorGrid {...props} />,
  };
}
