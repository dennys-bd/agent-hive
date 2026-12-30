import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { useContext } from 'react';
import type { State, Task } from '../../types';
import { t } from '@/i18n';
import { byYou, ordinal, PicksContext } from '@/lib/picks';

// The place in words: who put the task there, or what changes it. Dragging does only beside another card of the stage that has a place, and
// never over a priority, this task's or the other's
function placeTitle(task: Task, state: State, places: Record<string, number>, nth: string): string {
  const who = byYou(task);
  const place = t('pick.title', { nth });
  if (who !== undefined) return `${place} · ${who}`;
  const hasPeer = state.tasks.some((other) => other !== task && other.stage === task.stage && other.priority === undefined && places[other.item.itemId] !== undefined);
  return [place, ...(hasPeer ? [t('pick.title.drag')] : []), t('pick.title.moves')].join(' · ');
}

/** The task's place among the automation's next picks (#1394) in its card's footer. A priority's chevron stands for the dot; alone, on a task
 * put first or last that something still holds. */
export function NextPlace({ task, state }: { task: Task; state: State }) {
  const { places } = useContext(PicksContext).picks;
  const place = places[task.item.itemId];
  const who = byYou(task);
  if (place === undefined && who === undefined) return null;
  const Chevron = (task.priority ?? 0) > 0 ? ChevronUpIcon : ChevronDownIcon;
  const mark = who !== undefined && <span role="img" aria-label={who} className="mx-px inline-block align-[-1px]"><Chevron aria-hidden="true" className="size-2.5" /></span>;
  if (place === undefined) return <span title={who} className="shrink-0 text-muted-foreground">{mark}</span>;
  const nth = ordinal(place);
  return (
    <span title={placeTitle(task, state, places, nth)} className="shrink-0 text-muted-foreground">
      {who === undefined ? `${t('pick.next')} · ${nth}` : <>{t('pick.next')}{mark}{nth}</>}
    </span>
  );
}
