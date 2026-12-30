import { type ComponentProps, useContext } from 'react';
import { activityOf } from '../../activities';
import type { State, Task } from '../../types';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { t } from '@/i18n';
import { approveAction, approveLabel } from '@/lib/approve';
import { usePressed } from '@/lib/approve-press';
import { CreateTargetsContext } from '@/lib/create-targets';
import { approveCase } from '@/lib/task-state';

type Look = Pick<ComponentProps<typeof Button>, 'size' | 'variant' | 'className'>;

/** The approval's one button (#1240), on the status box and, `isShort`, on the card and the list row, where it says only mergear. Off from the press on
 * (#1352) and while its merge runs, it keeps the focus (aria-disabled). */
export function ApproveButton({ task, state, isShort = false, className = '', ...look }: { task: Task; state: State; isShort?: boolean } & Look) {
  const { hiveSource } = useContext(CreateTargetsContext); // #784: State does not carry it
  const isSent = usePressed(activityOf(state, task.item.itemId)?.id); // read before approveAction, which this render asks again once it changes
  const which = approveCase(task, state, hiveSource);
  const press = approveAction(task, state, hiveSource);
  const label = approveLabel(task, state, hiveSource);
  const isMerge = which === 'merge' || which === 'refused';
  return (
    <Button
      type="button" {...look} aria-disabled={press === undefined || undefined} aria-label={isShort && isMerge ? label : undefined}
      onClick={press} className={`${className} aria-disabled:cursor-default aria-disabled:opacity-60`}
    >
      {(isSent || which === 'merging' || which === 'checks') && <Spinner />}{isShort && isMerge ? t('approval.merge') : label}
    </Button>
  );
}
