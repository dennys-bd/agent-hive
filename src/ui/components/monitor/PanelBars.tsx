import type { ReactNode } from 'react';
import type { PanelActions } from '@/components/monitor/panel-actions';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { type PanelChip, sleepingFor } from '@/lib/monitor-panel';

// The bar under a panel's terminal, one at most
const Bar = ({ children }: { children: ReactNode }) => <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-2.5 py-2 text-xs">{children}</div>;

/** Under a sleeping session or terminal (#966): how long, and continuar, the only thing in the panel that wakes it. aria-disabled and not disabled,
 * so it keeps the focus while it waits. */
export function SleepingBar({ chip, actions }: { chip: PanelChip; actions: PanelActions }) {
  const text = sleepingFor(chip, Date.now());
  return (
    <Bar>
      <span title={text} className="min-w-0 flex-1 truncate text-muted-foreground">{text}</span>
      <Button
        type="button" size="xs" variant="outline" aria-disabled={actions.isWaking || undefined} onClick={actions.wake}
        className="aria-disabled:cursor-default aria-disabled:opacity-60"
      >
        {t('session.continue')}
      </Button>
    </Bar>
  );
}
