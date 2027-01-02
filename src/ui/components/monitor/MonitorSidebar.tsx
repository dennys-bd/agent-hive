import { useContext } from 'react';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { SidebarActivities } from '@/components/monitor/SidebarActivities';
import { DaemonAside, SidebarDaemon } from '@/components/monitor/SidebarDaemon';
import { MachineAside, SidebarMachine } from '@/components/monitor/SidebarMachine';
import { type SectionEntry, SidebarSections } from '@/components/monitor/SidebarSection';
import { useHealth } from '@/hooks/use-health';
import { useHealthProcesses } from '@/hooks/use-health-processes';
import { useWorktreesSize } from '@/hooks/use-health-worktrees';
import { t } from '@/i18n';
import { CreateTargetsContext } from '@/lib/create-targets';
import { sourceRows } from '@/lib/monitor-health';

const NO_SYNCS: NonNullable<MonitorSlotProps['syncs']> = {};

// Mounted only while the sidebar is drawn, and its polls with it (#984). The ages and the charts are read against now at each of their answers
function Sections({ activities, syncs = NO_SYNCS }: Pick<MonitorSlotProps, 'activities' | 'syncs'>) {
  const health = useHealth();
  const hiveRam = useHealthProcesses()?.ram;
  const worktrees = useWorktreesSize();
  const { configs, hiveSource } = useContext(CreateTargetsContext);
  const now = Date.now();
  const rows = sourceRows({ syncs, configs, hasHiveSource: hiveSource, health, now });
  const sections: SectionEntry[] = [
    {
      id: 'machine', title: t('monitor.machine.title'), aside: <MachineAside machine={health?.machine} />,
      body: <SidebarMachine health={health} hiveRam={hiveRam} worktrees={worktrees} activities={activities} now={now} />,
    },
    { id: 'daemon', title: t('monitor.daemon.title'), aside: <DaemonAside health={health} rows={rows} />, body: <SidebarDaemon health={health} rows={rows} now={now} /> },
    { id: 'activities', title: t('monitor.sidebar.activities', { n: activities.length }), body: <SidebarActivities activities={activities} /> },
  ];
  return <div className="flex min-h-0 flex-1 flex-col px-3 pt-1.5 pb-2 text-xs tabular-nums"><SidebarSections sections={sections} /></div>;
}

/** The monitor's left sidebar (#969). The container the rows' narrow layout asks is the whole column, its padding included. Under another view, or
 * with its side closed, it draws nothing: the dock keeps an inactive panel mounted and only transparent, so its rows would still be there for the
 * keyboard and a screen reader, and its polls would run for nobody. */
export function MonitorSidebar({ isShown, isSidebarOpen, activities, syncs }: MonitorSlotProps) {
  return (
    <section aria-label={t('dock.monitor')} className="@container flex min-h-0 flex-1 flex-col">
      {isShown && isSidebarOpen && <Sections activities={activities} syncs={syncs} />}
    </section>
  );
}
