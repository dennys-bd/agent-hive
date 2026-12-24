import { useEffect, useRef } from 'react';
import { copyOf } from '../../activities';
import { type CopiedKind, DOCUMENT_KINDS, isCopiedKind, type State, type Task } from '../../types';
import { act } from '@/components/actions';
import { t } from '@/i18n';
import { taskRef } from '@/lib/operations-activity';
import { toast } from '@/lib/toast';

interface Failure { id: string; task: Task; kind: CopiedKind; failedAt: string }

// #1315: a failure the user closed has no toast, in any window; the document in the details still says it
const failuresOf = (state: State): Failure[] => state.tasks.flatMap((task) => DOCUMENT_KINDS.filter(isCopiedKind).flatMap((kind) => {
  const { failedAt, isDismissed } = copyOf(state, task.item.itemId, kind);
  return failedAt === undefined || isDismissed ? [] : [{ id: `copy:${task.item.itemId}:${kind}`, task, kind, failedAt }];
}));

function tell({ id, task, kind }: Failure, isShown: () => boolean): void {
  const path = `/tasks/${encodeURIComponent(task.item.itemId)}/documents/${kind}/copy`;
  toast.error(t('copyFailed.title', { document: t(`copyFailed.${kind}`), ref: taskRef(task) }), {
    id, description: t('copyFailed.body'), duration: Number.POSITIVE_INFINITY, closeButton: true,
    action: { label: t('copyFailed.retry'), onClick: () => void act(path) },
    // sonner calls this for a toast taken away by the code too: only the user's close marks the failure
    onDismiss: () => { if (isShown()) void act(path, undefined, 'DELETE'); },
  });
}

/** Tells, wherever the user is, that the source refused the copy of a task's document (#1262). It follows the state: one toast per task and
 * kind, again when it fails again, gone when the failure is. In the main windows only: a detached one shows a single activity. */
export function CopyToastHost({ state }: { state: State | undefined }) {
  const shown = useRef(new Map<string, string>());
  useEffect(() => {
    if (state === undefined) return;
    const failures = failuresOf(state);
    for (const id of [...shown.current.keys()]) {
      if (failures.some((failure) => failure.id === id)) continue;
      shown.current.delete(id);
      toast.dismiss(id);
    }
    for (const failure of failures) {
      if (shown.current.get(failure.id) === failure.failedAt) continue;
      shown.current.set(failure.id, failure.failedAt);
      tell(failure, () => shown.current.has(failure.id));
    }
  }, [state]);
  return null;
}
