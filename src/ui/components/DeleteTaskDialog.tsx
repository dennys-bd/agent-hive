import { type KeyboardEvent, useContext, useId, useState } from 'react';
import { activityOf } from '../../activities';
import { canKeepOut } from '../../kept-out';
import { taskLabel } from '../../tasks';
import type { State, Task } from '../../types';
import { act } from '@/components/actions';
import { Confirm } from '@/components/Confirm';
import { DialogBase } from '@/components/DialogBase';
import { AlertDialogDescription } from '@/components/ui/alert-dialog';
import { t } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';

interface DeleteTaskDialogProps { task: Task; state: State; onClose(): void }

const closePath = (task: Task): string => `/tasks/${encodeURIComponent(task.item.itemId)}/close`;

// The way back: the source's page in Settings, at its tasks kept out. In a window with no Settings it only says where
function WayBack({ source, onClose }: { source: string; onClose(): void }) {
  const openSettings = useContext(OpenSettingsContext);
  const label = t('confirm.deleteTask.keepOut.link', { source });
  if (openSettings === undefined) return <span>{label}</span>;
  const go = (): void => {
    onClose();
    openSettings({ section: 'flow', source, keptOut: true });
  };
  // DialogBase runs the primary on Enter wherever the focus is: prevented here, or the link would delete the task
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!event.repeat) go();
  };
  return <button type="button" className="text-left text-review hover:underline" onClick={go} onKeyDown={onKeyDown}>{label}</button>;
}

interface KeepOutProps { source: string; checked: boolean; onChange(checked: boolean): void; onClose(): void }

function KeepOut({ source, checked, onChange, onClose }: KeepOutProps) {
  const id = useId();
  return (
    <div className="flex flex-col gap-0.5 text-[13px] leading-[19px]">
      <label className="flex cursor-pointer items-start gap-2">
        <input type="checkbox" className="mt-[2.5px] size-3.5 accent-foreground" checked={checked} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.checked)} />
        {t('confirm.deleteTask.keepOut')}
      </label>
      <p className="ml-[22px] text-pretty text-muted-foreground text-xs">{t('confirm.deleteTask.keepOut.where')} <WayBack source={source} onClose={onClose} /></p>
      <p id={`${id}-hint`} className="ml-[22px] text-pretty text-muted-foreground text-xs">{t('confirm.deleteTask.keepOut.hint')}</p>
    </div>
  );
}

// A source's task (#1392): on DialogBase and not Confirm, whose message is one paragraph with no room for a checkbox and a link
function DeleteSourceTask({ task, state, onClose }: DeleteTaskDialogProps) {
  const [isKeptOut, setIsKeptOut] = useState(state.keepDeletedOut ?? true); // mounted by each open, so it starts from the setting every time
  const { itemId, source, children = [] } = task.item;
  const isLocal = activityOf(state, itemId)?.local === true;
  const hasChildren = state.tasks.some((c) => c.item.parent === itemId || children.includes(c.item.itemId));
  const offersKeepOut = canKeepOut(task) && source !== undefined;
  return (
    <DialogBase
      open onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('confirm.title.deleteTask')} context={<span className="block truncate">{taskLabel(task)}</span>}
      primary={{ label: t('task.delete.confirm'), onConfirm: () => void act(closePath(task), offersKeepOut ? { keepOut: isKeptOut } : undefined) }}
    >
      <AlertDialogDescription asChild className="flex flex-col gap-2 text-[13px] leading-[19px] text-pretty">
        <div>
          <p>{t(isLocal ? 'confirm.deleteSourceTask.local' : 'confirm.deleteSourceTask')}</p>
          {hasChildren && <p>{t('confirm.deleteTask.children')}</p>}
        </div>
      </AlertDialogDescription>
      {offersKeepOut && <KeepOut source={source} checked={isKeptOut} onChange={setIsKeptOut} onClose={onClose} />}
    </DialogBase>
  );
}

/** excluir tarefa…'s confirm (#355, #542, #1392): what leaves the Hive, and on a source's task whether its polls may bring it back. */
export function DeleteTaskDialog({ task, state, onClose }: DeleteTaskDialogProps) {
  if (!task.created) return <DeleteSourceTask task={task} state={state} onClose={onClose} />;
  return (
    <Confirm
      open onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('confirm.title.deleteTask')} message={t('confirm.removeLocal')} confirmLabel={t('task.delete.confirm')} onConfirm={() => void act(closePath(task))}
    />
  );
}
