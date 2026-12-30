import { canPrioritize } from '../../priority';
import type { State, Task } from '../../types';
import { act } from '@/components/actions';
import { DROPDOWN_KIT, type MenuKit } from '@/components/menu-kit';
import { t } from '@/i18n';

/** Prioritize and deprioritize (#1394), under start on its own in the card's menu and in the details' ⋯, each with its menu's kit. The one in
 * use is the way back to the normal order. Absent while the reducer would refuse the move. */
export function PriorityItems({ task, state, kit = DROPDOWN_KIT }: { task: Task; state: State; kit?: MenuKit }) {
  if (!canPrioritize(task, state)) return null;
  const { Item } = kit;
  const { priority = 0 } = task;
  const moves = [priority > 0 ? 'normal' : 'first', priority < 0 ? 'normal' : 'last'] as const;
  return moves.map((to, i) => (
    <Item key={i === 0 ? 'first' : 'last'} title={t(`priority.${to}.title`)} onSelect={() => void act(`/tasks/${encodeURIComponent(task.item.itemId)}/priority`, { to })}>
      {t(`priority.${to}`)}
    </Item>
  ));
}
