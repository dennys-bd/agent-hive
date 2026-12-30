import { HeaderSlot } from '@/components/HeaderSlot';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { t } from '@/i18n';

/** The monitor's bar in the window header (#963). A benchmark run's header has no slot, so nothing that must work there may live here. */
export function MonitorBar(_props: MonitorSlotProps) {
  return <HeaderSlot><span className="whitespace-nowrap font-semibold text-[13px]">{t('rail.monitor')}</span></HeaderSlot>;
}
