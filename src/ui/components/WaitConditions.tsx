import { activityOf } from '../../activities';
import { stageOf } from '../../tasks';
import type { State, Task, WaitCondition } from '../../types';
import { LOCALE, type MessageKey, currentLanguage, t } from '@/i18n';

// The wait stage's conditions on the task card (#1189): one line, each condition of the stage in the stage's order, in the colour of how it stands.

type Work = Pick<State, 'stages' | 'activities' | 'activityRecords'>;

/** One condition of the wait the task is in: its name, the text the card shows, how it stands in words (the item's aria-label and title) and its colour. */
export interface WaitItem { condition: WaitCondition; name: string; text: string; state: string; isPassed: boolean; className: string }

const NAME: Record<WaitCondition, MessageKey> = { approval: 'wait.cond.approval', ci: 'wait.cond.ci', reviews: 'wait.cond.reviews', merge: 'wait.cond.merge' };
const MUTED = 'text-muted-foreground';

/** The conditions of the wait stage the task's live activity is in (#1181), each with how it stands now; undefined outside a wait. Passed beats
 * any CI state, a pending approval is the user's, a running CI says how many checks are done (StageCi.done counts the ones no longer pending,
 * not the ones that passed). */
export function waitConditions(task: Task, state: Work): WaitItem[] | undefined {
  const activity = activityOf(state, task.item.itemId);
  const wait = activity?.wait;
  if (wait === undefined) return undefined;
  const conditions = stageOf(state.stages, wait.stage)?.conditions ?? [];
  return conditions.map((condition): WaitItem => {
    const name = t(NAME[condition]);
    const item = (text: string, stateText: string, className: string, isPassed = false): WaitItem => ({ condition, name, text, state: stateText, isPassed, className });
    if (wait.passed.includes(condition)) return item(`✓ ${name}`, t('wait.state.passed'), 'text-working', true);
    if (condition === 'approval' && activity?.approval !== undefined) return item(name, t('wait.state.approval'), 'text-approval');
    const ci = condition === 'ci' ? activity?.ci : undefined;
    if (ci?.noRerun) return item(t('stageCi.noRerun'), t('wait.state.failed'), 'text-destructive');
    if (ci?.awaiting !== undefined) return item(name, t('wait.state.awaiting'), MUTED);
    if (ci?.waitingPr) return item(name, t('wait.state.waitingPr'), MUTED);
    if (ci?.done !== undefined && ci.total !== undefined) {
      return item(`${name} ${ci.done}/${ci.total}`, t('wait.state.ci', { n: ci.done, total: ci.total, running: ci.total - ci.done }), MUTED);
    }
    return item(name, t('wait.state.pending'), MUTED);
  });
}

/** "CI and reviews" in the viewer's language: the names of the conditions the wait still holds for. */
export const pendingList = (items: WaitItem[]): string =>
  new Intl.ListFormat(LOCALE[currentLanguage()], { type: 'conjunction' }).format(items.filter((i) => !i.isPassed).map((i) => i.name));

/** The conditions line (#1189): a list, one item each. Four conditions do not fit the card's width: they wrap, so the last one, often the only
 * one pending, is never cut. */
export function WaitConditions({ task, state }: { task: Task; state: Work }) {
  const items = waitConditions(task, state);
  if (items === undefined || items.length === 0) return null;
  return (
    <ul aria-label={t('wait.conditions')} className="flex min-w-0 flex-wrap gap-x-2.5 gap-y-0.5 whitespace-nowrap text-xs">
      {items.map((item) => {
        const label = `${item.name}: ${item.state}`;
        return <li key={item.condition} aria-label={label} title={label} className={`shrink-0 ${item.className}`}>{item.text}</li>;
      })}
    </ul>
  );
}
