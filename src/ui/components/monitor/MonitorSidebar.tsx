import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { t } from '@/i18n';

/** The monitor's left sidebar (#963), empty until its own leaf (#969). */
export function MonitorSidebar(_props: MonitorSlotProps) {
  return <section aria-label={t('dock.monitor')} className="flex min-h-0 flex-1 flex-col" />;
}
