import { type ReactNode, useState } from 'react';
import { finishBlocker } from '../../end';
import type { State, Task } from '../../types';
import { DeleteActivity } from '@/components/DeleteActivity';
import { CONTEXT_KIT, type MenuKit } from '@/components/menu-kit';
import { Reasoned } from '@/components/Reasoned';
import { t } from '@/i18n';
import { finishMessage, hasOwnWorktree } from '@/lib/finish-message';
import { useWorktreeCheck } from '@/lib/worktree-states';

/** concluir… (#1393): a task outside the flow, or one whose end failed, to the end. Absent in a flow, where a transition takes it there;
 * disabled with the reason while finishBlocker answers. The confirm and git's force popup are delete activity's, beside the caller's menu. */
export function useFinishTask(task: Task, state: State, { Item }: MenuKit = CONTEXT_KIT): { item: ReactNode; dialog: ReactNode } {
  const [isOpen, setIsOpen] = useState(false);
  const check = useWorktreeCheck(task.item.itemId, isOpen && hasOwnWorktree(task, state));
  const blocker = finishBlocker(task, state);
  if (blocker === 'inFlow') return { item: null, dialog: null };
  const item = (
    <Item disabled={blocker !== undefined} onSelect={() => setIsOpen(true)}>
      <Reasoned label={t('finish.item')} reason={blocker && t(`finish.blocked.${blocker}`)} />
    </Item>
  );
  const dialog = (
    <DeleteActivity
      url={`/tasks/${encodeURIComponent(task.item.itemId)}/finish`} message={finishMessage(task, state, check)} available confirm={{ open: isOpen, onOpenChange: setIsOpen }}
      title={t('finish.title')} confirmLabel={t('finish.button')} failedText={t('finish.failed')} forceTitle={t('finish.title')}
    />
  );
  return { item, dialog };
}
