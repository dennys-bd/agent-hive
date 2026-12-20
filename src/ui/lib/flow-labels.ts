import { approveActions } from '../../on-approve.js';
import { runsAgent } from '../../stage-agent.js';
import { type ApproveAction, DEFAULT_AGENT, type Stage, type StageAction, type Transition, type Trigger, TRIGGERS, type WaitCondition } from '../../types.js';
import { t, tPlural, type MessageKey } from '../i18n.js';
import { listOf } from './settings-languages.js';

// What the flowchart and the card write for a transition (#134): the fixed verdicts and the triggers in the viewer's language, an agent's own
// verdicts as the config writes them.

// #877: an evaluation's passed / failed is the judge's approval: aprovou / reprovou on its arrows and chips; the stored verdicts stay the fixed ones
const EVALUATE_VERDICT: Record<string, MessageKey> = { passed: 'flow.verdict.approved', failed: 'flow.verdict.rejected' };

/** A verdict as a pill reads it: passed / failed translated, as an evaluation's approval on an evaluate origin (#877), any other as written. */
export function verdictLabel(verdict: string, action?: StageAction | ''): string {
  const own = action === 'evaluate' ? EVALUATE_VERDICT[verdict] : undefined;
  if (own !== undefined) return t(own);
  return verdict === 'passed' ? t('flow.verdict.passed') : verdict === 'failed' ? t('flow.verdict.failed') : verdict;
}

/** A trigger as a pill reads it: the verdict's word, or the trigger's. */
export const triggerLabel = (when: Trigger, verdict?: string, action?: StageAction | ''): string => (when === 'verdict' ? verdictLabel(verdict ?? '', action) : t(`flow.trigger.${when}`));

/** An exit as NO_TRANSITION and TRIES_OUT store it (`approved`, `ciFailed`, `verdict:failed`), as the card writes it. */
export function exitLabel(name: string): string {
  if (name.startsWith('verdict:')) return verdictLabel(name.slice('verdict:'.length));
  const trigger = TRIGGERS.find((when) => when === name && when !== 'verdict');
  return trigger === undefined ? name : triggerLabel(trigger);
}

/** A transition's pill (#134): its own label, else its trigger's; an automatic one with a limit adds it, `falhou · 3x`. */
export function transitionLabel(transition: Pick<Transition, 'when' | 'verdict' | 'label' | 'maxTries'>, action?: StageAction | ''): string {
  const label = transition.label ?? triggerLabel(transition.when, transition.verdict, action);
  return transition.maxTries === undefined ? label : t('flow.tries', { label, n: transition.maxTries });
}

// The default path's exits: an agent's end, an approval, and a passed check
const isDefaultExit = (t: Pick<Transition, 'when' | 'verdict'>): boolean => t.when === 'done' || t.when === 'approved' || (t.when === 'verdict' && t.verdict === 'passed');

/** Whether the flow view draws a transition's pill (#908): the default path, a `done`, `approved` or `passed` arrow forward, goes unlabelled;
 * its own label, a back edge, a loop and any other trigger keep theirs. Settings draws every pill: there a pill is the button that selects it. */
export const showsPill = (transition: Pick<Transition, 'from' | 'to' | 'when' | 'verdict' | 'label'>, isBack: boolean): boolean =>
  transition.label !== undefined || isBack || transition.from === transition.to || !isDefaultExit(transition);

/** What a wait stage waits for, on one line (#1187): "aguarda aprovação, CI e revisões". */
export const waitLine = (conditions: readonly WaitCondition[]): string => {
  const names = conditions.map((condition) => t(`wait.cond.${condition}`));
  return names.length === 0 ? t('settings.stages.meta.wait.none') : t('settings.stages.meta.wait', { conditions: listOf(names, t('settings.formatters.and')) });
};

/** What approving a stage does, in a word (#1240). */
export const APPROVE_WORD: Record<ApproveAction, MessageKey> = { createTasks: 'settings.stages.meta.createTasks', merge: 'settings.stages.meta.merge' };
const joined = (...parts: string[]): string => parts.join(' · ');

/** Who runs a node, on one line (#134): the agent and its model, then the approval wait when it asks for one and what approving does (#1240); the commands; a wait
 * stage's conditions; the delete activity; only-shows for a stage with nothing to run. */
export function executorLine(stage: Stage): string {
  if (stage.action === 'commands') return (stage.commands ?? []).join(', ');
  const does = approveActions(stage).map((action) => t(APPROVE_WORD[action]));
  if (stage.action === 'wait') return joined(waitLine(stage.conditions ?? []), ...does);
  if (stage.action === 'evaluate') { // #877: who reads the work; the node's icon says it is an evaluation
    const n = stage.reviewers?.length ?? 0;
    return n === 0 ? t('settings.stages.meta.judge') : tPlural('settings.stages.meta.evaluate', n, { n });
  }
  if (stage.action === 'deleteActivity') return t('settings.stages.meta.deleteActivity');
  if (!runsAgent(stage)) return t('settings.stages.meta.show'); // #710: a skill stage names its agent and model as a prompt stage does
  const who = joined(stage.agent ?? DEFAULT_AGENT, ...(stage.model === undefined ? [] : [stage.model]));
  return stage.approval ? joined(who, t('settings.stages.meta.approval'), ...does) : who;
}
