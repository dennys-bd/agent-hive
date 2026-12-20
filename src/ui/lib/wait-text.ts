// What an external wait says (#1268), worded once for the card, the list, the details and the running block: the conditions still held, short in
// the text and whole in the tooltip.
import { activityOf } from '../../activities.js';
import { heldConditions } from '../../on-approve.js';
import type { StageCi, State, Task, WaitCondition } from '../../types.js';
import { statusText, t } from '../i18n.js';

type Work = Pick<State, 'activities' | 'activityRecords'> & Partial<Pick<State, 'stages'>>;
type CountedCi = StageCi & { done: number; total: number };

/** The wait's text, its tooltip, none when nothing is named, and whether its CI failed with no re-run. */
export interface WaitText { text: string; title?: string; isFailed: boolean }

const nameOf = (condition: WaitCondition): string => t(`wait.cond.${condition}`);

// A CI awaiting a maintainer or a PR runs no check, so its count says nothing
const isCounted = (ci: StageCi | undefined): ci is CountedCi =>
  ci?.done !== undefined && ci.total !== undefined && ci.awaiting === undefined && ci.waitingPr !== true;

const shortOf = (condition: WaitCondition, ci: StageCi | undefined): string =>
  (condition === 'ci' && isCounted(ci) ? `${nameOf(condition)} · ${ci.done}/${ci.total}` : nameOf(condition));

// How a condition stands, in words. StageCi.done counts the checks no longer pending, not the ones that passed
function standOf(condition: WaitCondition, ci: StageCi | undefined): string {
  if (condition !== 'ci' || ci === undefined) return t('wait.state.pending');
  if (ci.noRerun) return t('wait.state.failed');
  if (ci.awaiting !== undefined) return t('wait.state.awaiting');
  if (ci.waitingPr) return t('wait.state.waitingPr');
  return isCounted(ci) ? t('wait.state.ci', { n: ci.done, total: ci.total, running: ci.total - ci.done }) : t('wait.state.pending');
}

/** What the task's wait still waits for outside the user: "CI failed" alone once no re-run can be asked, else the conditions held. With none
 * held (the stage is gone, or every condition passed and the stage is not left yet) the state's own word. */
export function waitText(task: Task, state: Work): WaitText {
  const held = heldConditions({ ...state, stages: state.stages ?? [] }, task);
  if (held.length === 0) return { text: statusText('external'), isFailed: false };
  const ci = activityOf(state, task.item.itemId)?.ci;
  const title = held.map((condition) => `${nameOf(condition)}: ${standOf(condition, ci)}`).join('; ');
  if (held.includes('ci') && ci?.noRerun) return { text: t('stageCi.noRerun'), title, isFailed: true };
  const shorts = held.map((condition) => shortOf(condition, ci));
  const text = shorts.length === 1 ? t('wait.foot.one', { name: shorts[0] }) : t('wait.foot.many', { list: shorts.join('; ') });
  return { text, title, isFailed: false };
}
