import type { ReactNode } from 'react';
import { displayBinding } from '../../../shortcuts';
import { PinPicker } from '@/components/monitor/PinPicker';
import { Button } from '@/components/ui/button';
import { t, tPlural } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { isActive } from '@/lib/monitor-grid';
import { type MonitorFilter, updateMonitorView, withFilter } from '@/lib/monitor-view';
import { binding, isMac } from '@/lib/shortcut-bindings';

interface MonitorEmptyProps { filter: MonitorFilter; activities: readonly Activity[]; onPicked(key: string): void }

function EmptyState({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  return (
    <div className="flex max-w-[420px] flex-col items-center gap-2 text-center text-[13px] text-muted-foreground leading-[19px]">
      <p className="font-semibold text-[15px] text-foreground">{title}</p>
      <p>{line}</p>
      <div className="mt-1 flex items-center gap-2 text-foreground">{children}</div>
    </div>
  );
}

function FilterButton({ filter, label }: { filter: MonitorFilter; label: string }) {
  return <Button type="button" variant="outline" size="sm" onClick={() => updateMonitorView((view) => withFilter(view, filter))}>{label}</Button>;
}

// Where the pin is, then how many activities there are to look at instead
function pinnedLine(activities: readonly Activity[]): string {
  const keys = binding('toggleLeft');
  const hint = t('monitor.empty.pinnedHint', { key: keys === null ? '' : ` (${displayBinding(keys, isMac())})` });
  const active = activities.filter(isActive).length;
  return active === 0 ? hint : `${hint} ${tPlural('monitor.empty.activeNow', active, { n: active })}`;
}

/** What the monitor shows when the filter has no panel (#965), with a way out of it. */
export function MonitorEmpty({ filter, activities, onPicked }: MonitorEmptyProps) {
  if (filter === 'pinned') {
    return (
      <EmptyState title={t('monitor.empty.pinned')} line={pinnedLine(activities)}>
        <PinPicker activities={activities} onPicked={onPicked}><Button type="button" size="sm">{t('monitor.pinActivity')}</Button></PinPicker>
        <FilterButton filter="active" label={t('monitor.showActive')} />
      </EmptyState>
    );
  }
  return (
    <EmptyState title={t(`monitor.empty.${filter}`)} line={t(`monitor.empty.${filter}Hint`)}>
      <FilterButton filter="pinned" label={t('monitor.showPinned')} />
    </EmptyState>
  );
}
