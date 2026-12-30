import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { t } from '@/i18n';

/** The monitor's right sidebar (#963), empty until its own leaf: never the picked task's details. */
export function MonitorSide(_props: MonitorSlotProps) {
  return <section aria-label={t('dock.monitor')} className="flex min-h-0 flex-1 flex-col" />;
}
