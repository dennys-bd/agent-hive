import { hasFixedVerdicts } from '../../stage-agent.js';
import { isAutomatic, transitionKey } from '../../transitions.js';
import { END, FIXED_VERDICTS, type SourceAction, type Transition, type TransitionSession, type Trigger, WAIT_CONDITIONS, type WaitCondition } from '../../types.js';
import { t } from '../i18n.js';
import { triggerLabel } from './flow-labels.js';
import type { FlowDraft } from './settings-flows.js';
import { byRow, isAgentDraft, named, optional, type StageDraft, type StageRow } from './settings-stages.js';

// Settings › fluxo's transitions (#134): the draft ↔ Transition edges, keyed by the stage drafts' ids so a stage renamed while it is edited keeps
// its arrows, the choices the editor offers, and the form's own check before the server's.

/** A transition as the form edits it (#134). from / to: stage draft ids (to: END too); session: '' (the destination's), previous, new, or a stage
 * draft id to continue; maxTries as typed; sources keyed by source row id. id: a React key, never sent. */
export interface TransitionDraft {
  id: string; from: string; to: string; when: Trigger; verdict: string; label: string; prompt: string;
  session: '' | 'previous' | 'new' | { continueOf: string }; maxTries: string; sources: Record<string, SourceAction[]>;
}

const actionOf = (stages: readonly StageDraft[], id: string): StageDraft['action'] => stages.find((s) => s.id === id)?.action ?? '';
const idOf = (stages: readonly StageDraft[], name: string): string => stages.find((s) => s.name.trim() === name)?.id ?? '';
const nameOf = (stages: readonly StageDraft[], id: string): string => stages.find((s) => s.id === id)?.name.trim() ?? '';

/** The flow a stage draft belongs to (#565), by draft id. */
export const flowOfStage = (stages: readonly StageDraft[], id: string | undefined): string | undefined => stages.find((s) => s.id === id)?.flow;

/** A flow's name as the form shows it (#691): sem nome for a blank one or one gone. */
export const flowName = (flows: readonly FlowDraft[], id: string | undefined): string => flows.find((f) => f.id === id)?.name.trim() || t('settings.flows.unnamed');

/** A stage as `flow` names it (#691): bare in its own flow, `<flow> · <stage>` in another, so a crossing is never said by the arrow alone;
 * fim for the end, sem nome for a blank stage or one gone. */
export function stageNameIn(stages: readonly StageDraft[], flows: readonly FlowDraft[], id: string, flow: string | undefined): string {
  if (id === END) return t('flow.end');
  const stage = stages.find((s) => s.id === id);
  const name = stage?.name.trim() || t('settings.stages.unnamed');
  return stage === undefined || stage.flow === flow ? name : `${flowName(flows, stage.flow)} · ${name}`;
}

/** Whether a transition enters a stage of another flow than the one it leaves (#691); fim is no flow. */
export const isCrossFlow = (d: TransitionDraft, stages: readonly StageDraft[]): boolean => {
  const to = flowOfStage(stages, d.to);
  return to !== undefined && to !== flowOfStage(stages, d.from);
};

/** The patch for retargeting a transition to `to` (#691): a session that continues a stage of neither the origin's flow nor the new target's
 * falls back to the destination's, since the parser refuses any other flow and the save would fail. */
export function retargetPatch(d: TransitionDraft, to: string, stages: readonly StageDraft[]): Partial<TransitionDraft> {
  if (typeof d.session !== 'object') return { to };
  const kept = [flowOfStage(stages, d.from), flowOfStage(stages, to)];
  return kept.includes(flowOfStage(stages, d.session.continueOf)) ? { to } : { to, session: '' };
}

/** `<from> → <to>`, both as `flow` names them (#691): the crossing pills and the refusals. */
export const routeName = (d: TransitionDraft, stages: readonly StageDraft[], flows: readonly FlowDraft[], flow: string | undefined): string =>
  `${stageNameIn(stages, flows, d.from, flow)} → ${stageNameIn(stages, flows, d.to, flow)}`;

/** A transition as the chart names it (#134): `Plan → Review · terminou`, the editor's title and the form's messages (#918); another flow's
 * target as `<flow> · <stage>` (#691). */
export const draftTitle = (d: TransitionDraft, stages: readonly StageDraft[], flows: readonly FlowDraft[]): string =>
  `${routeName(d, stages, flows, flowOfStage(stages, d.from))} · ${triggerLabel(d.when, d.verdict, actionOf(stages, d.from))}`;

/** A transition's words without its tries (#691): its own label, else its trigger's; the chega de hint reads it. */
export const exitLabel = (d: TransitionDraft, stages: readonly StageDraft[]): string => d.label.trim() || triggerLabel(d.when, d.verdict, actionOf(stages, d.from));

export function transitionDraft(t: Transition, stages: readonly StageDraft[], rows: readonly StageRow[]): TransitionDraft {
  const session = t.session === undefined ? '' : typeof t.session === 'string' ? t.session : { continueOf: idOf(stages, t.session.continueOf) };
  return {
    id: crypto.randomUUID(), from: idOf(stages, t.from), to: t.to === END ? END : idOf(stages, t.to), when: t.when, verdict: t.verdict ?? '', label: t.label ?? '',
    prompt: t.prompt ?? '', session, maxTries: t.maxTries === undefined ? '' : String(t.maxTries), sources: byRow(t.sources, rows),
  };
}

// Absent keys stay absent, so hive.config.json stays clean: a verdict only with its trigger, tries only on an automatic one
export function transitionFrom(d: TransitionDraft, stages: readonly StageDraft[], rows: readonly StageRow[]): Transition {
  const session: TransitionSession | undefined = d.session === '' ? undefined : typeof d.session === 'string' ? d.session : { continueOf: nameOf(stages, d.session.continueOf) };
  const sources = named(d.sources, rows);
  return {
    from: nameOf(stages, d.from), to: d.to === END ? END : nameOf(stages, d.to), when: d.when, ...(d.when === 'verdict' ? { verdict: d.verdict } : {}),
    ...optional('label', d.label), ...(d.prompt.trim() === '' ? {} : { prompt: d.prompt }), ...(session === undefined ? {} : { session }),
    ...(isAutomatic(d.when) && d.maxTries.trim() !== '' ? { maxTries: Number(d.maxTries.trim()) } : {}), ...(Object.keys(sources).length === 0 ? {} : { sources }),
  };
}

/** The verdicts a stage draft gives (#134): the fixed ones on commands and wait for CI, its own on a prompt stage, none otherwise. */
export function draftVerdicts(stage: StageDraft): readonly string[] {
  if (hasFixedVerdicts(stage)) return FIXED_VERDICTS;
  return isAgentDraft(stage) ? stage.verdicts : []; // #710: a skill stage's own too
}

/** What each condition of a wait fires on its own (#1187): approval's feedback, a failed CI, a review asking for changes, a merged PR. */
export const CONDITION_TRIGGER: Readonly<Record<WaitCondition, Trigger>> = { approval: 'feedback', ci: 'ciFailed', reviews: 'changesRequested', merge: 'merged' };

// #134: approval is an agent stage's; one left on by another action counts for nothing
const asksApproval = (stage: StageDraft): boolean => isAgentDraft(stage) && stage.approval;

/** The triggers a stage draft may fire, as the parser allows them (#134): passed and each checked condition's own out of a wait (#1187); approved
 * and feedback on approval; done on any other stage that ends by itself; verdict when it has verdicts. A stage with fixed verdicts only ends with one. */
export function triggersOf(stage: StageDraft): Trigger[] {
  if (stage.action === 'wait') return ['passed', ...WAIT_CONDITIONS.filter((c) => stage.conditions.includes(c)).map((c) => CONDITION_TRIGGER[c])];
  const verdict: Trigger[] = draftVerdicts(stage).length > 0 ? ['verdict'] : [];
  if (asksApproval(stage)) return ['approved', 'feedback', ...verdict];
  return hasFixedVerdicts(stage) ? verdict : ['done', ...verdict];
}

// #1187: a negative outcome of a wait goes back to work; the rest goes on
const GOES_BACK: readonly Trigger[] = ['ciFailed', 'changesRequested', 'feedback'];

// The nearest earlier stage of the flow that runs an agent on a negative outcome, else the next stage, else the end
function targetOf(from: StageDraft, stages: readonly StageDraft[], trigger?: Trigger): string {
  const index = stages.findIndex((s) => s.id === from.id);
  const isBack = trigger !== undefined && GOES_BACK.includes(trigger);
  const worker = isBack ? stages.slice(0, index).filter((s) => s.flow === from.flow && isAgentDraft(s)).at(-1) : undefined;
  return (worker ?? stages[index + 1])?.id ?? END;
}

/** A new arrow from `from` (#134): to the next stage in the array, or end after the last, by the trigger its end fires first. With a `trigger`
 * (#1187, a wait's row), by that one, and a negative outcome goes back to the nearest earlier agent stage. */
export function emptyTransition(from: StageDraft, stages: readonly StageDraft[], trigger?: Trigger): TransitionDraft {
  const when = trigger ?? triggersOf(from)[0];
  return {
    id: crypto.randomUUID(), from: from.id, to: targetOf(from, stages, trigger), when: when ?? 'done', verdict: when === 'verdict' ? draftVerdicts(from)[0] ?? '' : '',
    label: '', prompt: '', session: '', maxTries: '', sources: {},
  };
}

/** The transitions once a stage is removed (#134): its arrows go with it, and a session that continued it falls back to the destination's. */
export const withoutStage = (transitions: readonly TransitionDraft[], id: string): TransitionDraft[] =>
  transitions.filter((d) => d.from !== id && d.to !== id).map((d) => (typeof d.session === 'object' && d.session.continueOf === id ? { ...d, session: '' } : d));

/** The transitions once the stage list changed (#134): the arrows of a stage that left the list go with it. */
export function transitionsKept(transitions: readonly TransitionDraft[], stages: readonly StageDraft[]): TransitionDraft[] {
  const gone = [...new Set(transitions.flatMap((d) => [d.from, d.to]))].filter((id) => id !== END && !stages.some((s) => s.id === id));
  return gone.reduce((list, id) => withoutStage(list, id), [...transitions]);
}

// How a stage is left once all went well (#1187)
function mainExit(stage: StageDraft): Pick<TransitionDraft, 'when' | 'verdict'> {
  if (stage.action === 'wait') return { when: 'passed', verdict: '' };
  if (hasFixedVerdicts(stage)) return { when: 'verdict', verdict: 'passed' };
  return { when: asksApproval(stage) ? 'approved' : 'done', verdict: '' };
}

/** The transitions once a stage changed from `before` to `after`: its main exit follows when an agent stage's approval moved (#918) or the
 * action became or stopped being a wait (#1187). Its other exits stay for the save check to point at, and every other stage's as they are. */
export function withMainExit(transitions: readonly TransitionDraft[], before: StageDraft, after: StageDraft): TransitionDraft[] {
  const isApprovalMoved = before.action === after.action && asksApproval(before) !== asksApproval(after);
  const isWaitMoved = before.action !== after.action && (before.action === 'wait' || after.action === 'wait');
  if (!isApprovalMoved && !isWaitMoved) return [...transitions];
  const [from, to] = [mainExit(before), mainExit(after)];
  const isMain = (d: TransitionDraft): boolean => d.from === before.id && d.when === from.when && (d.when !== 'verdict' || d.verdict === from.verdict);
  return transitions.map((d) => (isMain(d) ? { ...d, ...to } : d));
}

/** A transition's pill (#134): its own label, else its trigger's, with its tries on an automatic one. */
export function draftLabel(d: TransitionDraft, stages: readonly StageDraft[]): string {
  const label = exitLabel(d, stages);
  return isAutomatic(d.when) && /^[1-9]\d*$/.test(d.maxTries.trim()) ? t('flow.tries', { label, n: d.maxTries.trim() }) : label;
}

/** Why the parser would refuse a transition (#134, #918): `settings.transitions.error.<reason>` says it. */
export type TransitionReason = 'ends' | 'verdict' | 'tries' | 'twin' | 'needsApproval' | 'useApproved' | 'useVerdict' | 'usePassed' | 'onlyWait';

// #1181, the parser's checkWaitTrigger: what only leaves a wait, and what never leaves one
const WAIT_ONLY: readonly Trigger[] = ['passed', 'ciFailed', 'changesRequested', 'merged'];
const NEVER_WAIT: readonly Trigger[] = ['done', 'approved', 'verdict'];

// One transition against the parser's rules, in parseTransition's order (config-transitions.ts). The trigger rules read triggersOf, so the
// form and the parser keep one rule; tries count only on an automatic trigger, as transitionFrom sends them only there.
function reasonOf(d: TransitionDraft, stages: readonly StageDraft[], isTwin: boolean): TransitionReason | undefined {
  const origin = stages.find((s) => s.id === d.from);
  if (origin === undefined || (d.to !== END && !stages.some((s) => s.id === d.to))) return 'ends';
  const isWait = origin.action === 'wait';
  if (!isWait && WAIT_ONLY.includes(d.when)) return 'onlyWait';
  if (isWait && NEVER_WAIT.includes(d.when)) return 'usePassed';
  if (d.when === 'verdict' && !draftVerdicts(origin).includes(d.verdict)) return 'verdict';
  // a wait's trigger whose condition is off is waitsProblem's (settings-wait.ts), which runs earlier and names the condition
  if (!isWait && !triggersOf(origin).includes(d.when)) return d.when !== 'done' ? 'needsApproval' : asksApproval(origin) ? 'useApproved' : 'useVerdict';
  if (isAutomatic(d.when) && d.maxTries.trim() !== '' && !/^[1-9]\d*$/.test(d.maxTries.trim())) return 'tries';
  return isTwin ? 'twin' : undefined;
}

/** The first transition the parser would refuse (#134), in list order, by its draft id and why (#918). The server checks the rest. */
export function transitionsProblem(transitions: readonly TransitionDraft[], stages: readonly StageDraft[]): { id: string; reason: TransitionReason } | undefined {
  const keys = transitions.map((d) => transitionKey({ from: d.from, when: d.when, verdict: d.when === 'verdict' ? d.verdict : undefined }));
  for (const [i, d] of transitions.entries()) {
    const reason = reasonOf(d, stages, keys.indexOf(keys[i]) !== i);
    if (reason !== undefined) return { id: d.id, reason };
  }
  return undefined;
}
