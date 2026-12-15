import type { ReactElement } from 'react';
import { act } from '@/components/actions';
import { DialogBase } from '@/components/DialogBase';
import { AlertDialogDescription } from '@/components/ui/alert-dialog';
import { t } from '@/i18n';
import { experimentText, itemsText } from '@/lib/open-work-text';
import { hasOpenWork } from '../../../open-work.js';
import type { OpenWork, Signal } from '../../../types.js';

interface ShutdownDialogProps { armed: boolean; signal: Signal; work: OpenWork; trigger: ReactElement }

// What the shutdown waits for (#1201): an activity per entry, its title over what it holds, then the experiments
function WorkList({ work }: { work: OpenWork }) {
  return (
    <ul className="flex flex-col gap-2 text-[13px] leading-[19px]">
      {work.groups.map(({ title, items }, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two workspaces may each hold a task of the same title, and a line keeps no state
        <li key={at} className="min-w-0">
          <div className="truncate" title={title}>{title}</div>
          <div className="text-muted-foreground">{itemsText(items)}</div>
        </li>
      ))}
      {work.experiments.map((name, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two experiments may share a name, and a line keeps no state
        <li key={`experiment-${at}`} className="truncate" title={name}>{experimentText(name)}</li>
      ))}
    </ul>
  );
}

const messageOf = (armed: boolean, work: OpenWork): string => {
  if (armed) return t('confirm.shutdown.armed');
  return t(hasOpenWork(work) ? 'confirm.shutdown' : 'confirm.shutdown.idle');
};

/** The power button's dialog (#233, #1201): before arming it asks and lists what the shutdown will wait for; armed, it lists what still holds
 * it and its action cancels the shutdown. The caller keys it by `armed`, so a mode that changes under it closes it. */
export function ShutdownDialog({ armed, signal, work, trigger }: ShutdownDialogProps) {
  return (
    <DialogBase
      size="md" title={t('confirm.title.shutdown')} trigger={trigger} cancelLabel={armed ? t('base.close') : undefined}
      context={<span data-signal={signal} className="signal-pill rounded-full px-2 text-xs font-medium leading-[18px]">{signal}</span>}
      primary={{ label: t(armed ? 'shutdown.cancel' : 'shutdown.arm'), onConfirm: () => act('/shutdown', { armed: !armed }) }}
    >
      <div className="flex flex-col gap-3">
        <AlertDialogDescription className="text-[13px] leading-[19px] text-pretty">{messageOf(armed, work)}</AlertDialogDescription>
        {hasOpenWork(work) && <WorkList work={work} />}
      </div>
    </DialogBase>
  );
}
