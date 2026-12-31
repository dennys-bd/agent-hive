import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { SidebarActivities } from '@/components/monitor/SidebarActivities';
import { type SectionEntry, SidebarSections } from '@/components/monitor/SidebarSection';
import { t } from '@/i18n';

/** The monitor's left sidebar (#969). The container the rows' narrow layout asks is the whole column, its padding included. Under another view it draws
 * nothing: the dock keeps an inactive panel mounted and only transparent, so its rows would still be there for the keyboard and a screen reader. */
export function MonitorSidebar({ isShown, activities }: MonitorSlotProps) {
  const sections: SectionEntry[] = [
    { id: 'activities', title: t('monitor.sidebar.activities', { n: activities.length }), body: <SidebarActivities activities={activities} /> },
  ];
  return (
    <section aria-label={t('dock.monitor')} className="@container flex min-h-0 flex-1 flex-col">
      {isShown && <div className="flex min-h-0 flex-1 flex-col px-3 pt-1.5 pb-2 text-xs tabular-nums"><SidebarSections sections={sections} /></div>}
    </section>
  );
}
