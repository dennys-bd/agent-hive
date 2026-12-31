import { MonitorBar } from '@/components/monitor/MonitorBar';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { t } from '@/i18n';
import { pinnedCounts } from '@/lib/monitor-grid';
import { useMonitorView } from '@/lib/monitor-view';

const NONE_BELOW: ReadonlySet<string> = new Set(); // temporary: no panel is drawn yet, so none is below

/** The monitor's centre (#963): mounted under every view, drawing nothing while hidden. No panel yet, so it is the pinned filter's empty state. */
export function MonitorGrid({ isShown, activities }: MonitorSlotProps) {
  const view = useMonitorView();
  if (!isShown) return null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center">
      <MonitorBar counts={pinnedCounts(activities, view, NONE_BELOW)} />
      <p className="text-center font-semibold text-[15px] text-foreground">{t('monitor.empty.pinned')}</p>
    </div>
  );
}
