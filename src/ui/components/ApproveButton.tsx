import { type ComponentProps, useContext, useId } from 'react';
import type { State, Task } from '../../types';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { t } from '@/i18n';
import { approveAction, approveLabel, approveReason } from '@/lib/approve';
import { CreateTargetsContext } from '@/lib/create-targets';
import { approveCase } from '@/lib/task-state';

type Look = Pick<ComponentProps<typeof Button>, 'size' | 'variant' | 'className'>;

/** The approval's one button (#1240), on the status box and, `isShort`, on the card and the list row, where it says only mergear. Off, it keeps the
 * focus (aria-disabled) and a blocked one says what is still to pass: under it, or on the short one as its title. */
export function ApproveButton({ task, state, isShort = false, className = '', ...look }: { task: Task; state: State; isShort?: boolean } & Look) {
  const { hiveSource } = useContext(CreateTargetsContext); // #784: State does not carry it
  const reasonId = useId();
  const which = approveCase(task, state, hiveSource);
  const press = approveAction(task, state, hiveSource);
  const label = approveLabel(task, state, hiveSource);
  const reason = which === 'blocked' ? approveReason(task, state) : undefined;
  const isMerge = which === 'merge' || which === 'refused' || which === 'blocked';
  return (
    <>
      <Button
        type="button" {...look} aria-disabled={press === undefined || undefined} aria-label={isShort && isMerge ? label : undefined} title={isShort ? reason : undefined}
        aria-describedby={!isShort && reason !== undefined ? reasonId : undefined} onClick={press} className={`${className} aria-disabled:cursor-default aria-disabled:opacity-60`}
      >
        {(which === 'merging' || which === 'checks') && <Spinner />}{isShort && isMerge ? t('approval.merge') : label}
      </Button>
      {!isShort && reason !== undefined && <p id={reasonId} className="w-full text-muted-foreground text-xs">{reason}</p>}
    </>
  );
}
