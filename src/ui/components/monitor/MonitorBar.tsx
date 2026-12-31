import { HeaderSlot } from '@/components/HeaderSlot';
import { ButtonKeyHint } from '@/components/KeyHint';
import { OrganizeBar, type OrganizeBarProps } from '@/components/monitor/Organize';
import { Button } from '@/components/ui/button';
import { t, tPlural } from '@/i18n';
import type { PinnedCounts } from '@/lib/monitor-grid';
import { FILTER_SHORTCUTS, startOrganizing, updateMonitorView, useIsOrganizing, useMonitorView, withFilter } from '@/lib/monitor-view';

function summaryOf({ pinned, below, waiting, approval }: PinnedCounts): string {
  if (pinned === 0) return t('monitor.summary.none');
  return [
    tPlural('monitor.summary.pinned', pinned, { n: pinned }),
    ...(below > 0 ? [t('monitor.summary.below', { n: below })] : []),
    ...(waiting > 0 ? [t('monitor.summary.waiting', { n: waiting })] : []),
    ...(approval > 0 ? [t('monitor.summary.approval', { n: approval })] : []),
  ].join(' · ');
}

// The header drags the window (#583): the buttons opt out to keep their clicks
function Filters() {
  const { filter: current } = useMonitorView();
  return (
    <fieldset aria-label={t('monitor.filter')} className="flex shrink-0 gap-0.5 rounded-md bg-accent p-0.5 font-medium [&_button]:[-webkit-app-region:no-drag]">
      {FILTER_SHORTCUTS.map(([filter, id]) => (
        <button
          key={filter} type="button" aria-pressed={filter === current} onClick={() => updateMonitorView((view) => withFilter(view, filter))}
          className={`flex items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 py-[3px] ${filter === current ? 'bg-background text-foreground' : 'text-soft hover:text-foreground'}`}
        >
          {t(`monitor.filter.${filter}`)}<ButtonKeyHint id={id} />
        </button>
      ))}
    </fieldset>
  );
}

/** The monitor's bar in the window header (#963, #965): what is pinned, whatever the filter, the filter, and organizar (#967), whose own bar takes
 * their place. A benchmark run's header has no slot, so nothing that must work there may live here. */
export function MonitorBar({ counts, ...organize }: { counts: PinnedCounts } & OrganizeBarProps) {
  const isOrganizing = useIsOrganizing();
  return (
    <HeaderSlot>
      <div className="flex h-full min-w-0 flex-1 items-center gap-2.5 px-3 text-xs">
        <span className="whitespace-nowrap font-semibold text-[13px]">{t('rail.monitor')}</span>
        <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-border" />
        {isOrganizing ? <OrganizeBar {...organize} /> : (
          <>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{summaryOf(counts)}</span>
            <Filters />
            <Button type="button" size="xs" variant="outline" className="shrink-0 [-webkit-app-region:no-drag]" onClick={startOrganizing}>
              {t('monitor.organize')}<ButtonKeyHint id="monitorOrganize" />
            </Button>
          </>
        )}
      </div>
    </HeaderSlot>
  );
}
