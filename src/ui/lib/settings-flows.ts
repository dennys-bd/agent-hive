import { isFlowName, MAIN_FLOW } from '../../flows.js';
import { timeoutMs } from '../../timeout.js';
import type { AgentId, Flow } from '../../types.js';
import { t } from '../i18n.js';
import type { SettingsDraft, SettingsProblem } from './settings-form.js';
import { badEvaluation, emptyStage, isEmptyOrDuration, isEmptyOrNonNegativeInt, orphanContinue, readsCi, stageFrom, stageNameClash, type StageDraft } from './settings-stages.js';
import { draftTitle, flowOfStage, type TransitionDraft, transitionFrom, transitionsKept, transitionsProblem, withoutStage } from './settings-transitions.js';

// Settings › fluxo's flows (#565), out of settings-form.ts, which is at its limit: the draft keeps flat stage and transition lists in flow order,
// each stage tagged with its flow; these edges scope, merge and send them, and judge the flows.

export interface FlowDraft { id: string; name: string } // id: a React key and what a StageDraft's flow holds, never sent; name as typed
export interface ScopedFlow { stages: StageDraft[]; transitions: TransitionDraft[] }
export type FlowsDraft = Pick<SettingsDraft, 'flows' | 'stages' | 'transitions'>;

const emptyFlow = (name: string): FlowDraft => ({ id: crypto.randomUUID(), name });

/** One draft per saved flow; an empty config gets one named MAIN_FLOW, the name the parser's migration gives a flat comb (#564). */
export const flowDrafts = (saved: readonly Flow[]): FlowDraft[] => (saved.length === 0 ? [emptyFlow(MAIN_FLOW)] : saved.map((f) => emptyFlow(f.name)));

export function scopedFlow(draft: FlowsDraft, flow: string): ScopedFlow {
  const stages = draft.stages.filter((s) => s.flow === flow);
  return { stages, transitions: draft.transitions.filter((d) => stages.some((s) => s.id === d.from)) };
}

/** The flat lists with `flow`'s part replaced by `next` (the stage editor's change), every flow in its draft order. An arrow is kept while its
 * stages are in any flow (#691: a transition may enter another flow's stage), and a stage that left the list takes its arrows with it and
 * turns every flow's continueOf of it back to the destination's session (#134). */
export function withFlowEdit(draft: FlowsDraft, flow: string, next: ScopedFlow): ScopedFlow {
  const stages = draft.flows.flatMap((f) => (f.id === flow ? next.stages : scopedFlow(draft, f.id).stages));
  const edited = draft.flows.flatMap((f) => (f.id === flow ? next.transitions : scopedFlow(draft, f.id).transitions));
  const gone = draft.stages.filter((s) => !stages.some((n) => n.id === s.id)).map((s) => s.id);
  return { stages, transitions: transitionsKept(gone.reduce((list, id) => withoutStage(list, id), edited), stages) };
}

/** The other flows' transitions into `stage` (#691): what refuses its removal and lists it in chega de. */
export const enteringStage = (draft: FlowsDraft, stage: string): TransitionDraft[] =>
  draft.transitions.filter((d) => d.to === stage && flowOfStage(draft.stages, d.from) !== flowOfStage(draft.stages, stage));

/** The other flows' transitions into a stage of `flow` (#691): what refuses its deletion and draws its incoming pills. */
export const enteringFlow = (draft: FlowsDraft, flow: string): TransitionDraft[] =>
  draft.transitions.filter((d) => flowOfStage(draft.stages, d.to) === flow && flowOfStage(draft.stages, d.from) !== flow);

/** + fluxo > criar (spec decision 1): the flow with one empty stage and no transition, since the parser needs a stage per flow. */
export function withNewFlow(draft: FlowsDraft, name: string, defaultAgent: AgentId): { id: string; patch: Pick<SettingsDraft, 'flows' | 'stages'> } {
  const flow = emptyFlow(name.trim());
  return { id: flow.id, patch: { flows: [...draft.flows, flow], stages: [...draft.stages, emptyStage(flow.id, defaultAgent)] } };
}

export function withoutFlow(draft: FlowsDraft, flow: string): FlowsDraft {
  const flows = draft.flows.filter((f) => f.id !== flow);
  return { flows, stages: draft.stages.filter((s) => s.flow !== flow), transitions: flows.flatMap((f) => scopedFlow(draft, f.id).transitions) };
}

/** parseFlows' name rules (#564): non-empty once trimmed, and unique among the draft's flows (`id`, the flow being renamed, excepted). */
export function flowNameProblem(name: string, flows: readonly FlowDraft[], id?: string): 'settings.flows.error.name' | 'settings.flows.error.duplicate' | undefined {
  const trimmed = name.trim();
  if (!isFlowName(trimmed)) return 'settings.flows.error.name';
  return flows.some((f) => f.id !== id && f.name.trim() === trimmed) ? 'settings.flows.error.duplicate' : undefined;
}

/** The flows the parser would refuse (#565), first problem wins: a flow name, a flow with no stage, then a stage name another flow holds,
 * pointing at the later of the two stages, the one being edited. */
export function flowsProblem({ flows, stages }: Pick<SettingsDraft, 'flows' | 'stages'>): SettingsProblem | undefined {
  const named = flows.find((f) => flowNameProblem(f.name, flows, f.id) !== undefined);
  const key = named && flowNameProblem(named.name, flows, named.id);
  if (named && key) return { section: 'flow', message: t(key, { name: named.name.trim() }) };
  const empty = flows.find((f) => !stages.some((s) => s.flow === f.id));
  if (empty) return { section: 'flow', message: t('settings.flows.error.empty', { flow: empty.name.trim() }) };
  const clash = stages.filter((s) => stageNameClash(stages, flows, s.id) !== undefined).at(-1);
  const holder = clash && stageNameClash(stages, flows, clash.id);
  return clash && holder ? { section: 'flow', message: t('settings.stages.error.otherFlow', { flow: holder }), stage: clash.id } : undefined;
}

/** The body's flows (#565): each flow's stages in draft order and each transition under its from stage's flow, names trimmed. */
export function flowsFrom({ flows, stages, transitions, sources }: FlowsDraft & Pick<SettingsDraft, 'sources'>): Flow[] {
  return flows.map((f) => {
    const own = scopedFlow({ flows, stages, transitions }, f.id);
    return { name: f.name.trim(), stages: own.stages.map((c) => stageFrom(c, sources)), transitions: own.transitions.map((d) => transitionFrom(d, stages, sources)) };
  });
}

// #134, #918: the first arrow the parser would refuse, named as the chart names it, with its id so Settings selects it
export function transitionsDraftProblem(draft: SettingsDraft): SettingsProblem | undefined {
  const bad = transitionsProblem(draft.transitions, draft.stages);
  const transition = draft.transitions.find((d) => d.id === bad?.id);
  if (bad === undefined || transition === undefined) return undefined;
  const stage = draft.stages.find((s) => s.id === transition.from)?.name.trim() || t('settings.stages.unnamed');
  const message = t(`settings.transitions.error.${bad.reason}`, { name: draftTitle(transition, draft.stages, draft.flows), stage });
  return { section: 'flow', message, transition: bad.id };
}

// #834: how long a wait gives each check, in the TIMEOUT grammar; an empty one is no limit. An empty check list is waitsProblem's (#1187)
const badWait = (c: StageDraft): boolean => readsCi(c) && c.timeout.trim() !== '' && timeoutMs(c.timeout) === undefined;

// #598: a wait's queue limit in the TIMEOUT grammar; an empty one is no limit
const badQueue = (c: StageDraft): boolean => readsCi(c) && c.queueTimeout.trim() !== '' && timeoutMs(c.queueTimeout) === undefined;

export function stagesProblem(stages: StageDraft[], defaultAgent: AgentId): SettingsProblem | undefined {
  if (stages.length === 0) return { section: 'flow', message: t('settings.stages.none') };
  const bad = stages.findIndex((c) => c.name.trim() === '' || !isEmptyOrDuration(c.after) || !isEmptyOrNonNegativeInt(c.maxWorkers) || (c.action === 'commands' && c.commands.length === 0)); // #755: the parser refuses an empty list
  if (bad !== -1) return { section: 'flow', message: t('settings.stages.error', { n: bad + 1 }) };
  // #1187: approval on a stage with nothing to run is the old gate, which the parser still takes; here it is a prompt not written yet
  const blank = stages.findIndex((c) => c.action === '' && c.approval && c.prompt.trim() === '');
  if (blank !== -1) return { section: 'flow', message: t('settings.stages.error.prompt', { n: blank + 1 }), stage: stages[blank].id, setting: 'settings.stages.prompt' };
  const unpicked = stages.findIndex((c) => c.action === 'skill' && c.skill === ''); // #710: a skill stage with none runs nothing; the parser refuses it
  if (unpicked !== -1) return { section: 'flow', message: t('settings.stages.error.skill', { n: unpicked + 1 }) };
  const orphan = orphanContinue(stages, defaultAgent); // #710: the first stage of an agent has no session of it to continue
  if (orphan !== -1) return { section: 'flow', message: t('settings.stages.error.continue', { n: orphan + 1, agent: stages[orphan]?.agent || defaultAgent }) };
  const wait = stages.findIndex(badWait);
  if (wait !== -1) return { section: 'flow', message: t('settings.stages.error.ci', { n: wait + 1 }) };
  const queued = stages.find(badQueue);
  if (queued) return { section: 'flow', message: t('settings.error.queueTimeout', { stage: queued.name.trim() }) };
  const judged = stages.findIndex(badEvaluation); // #877: the parser refuses each one
  return judged === -1 ? undefined : { section: 'flow', message: t('settings.stages.error.evaluate', { n: judged + 1 }) };
}
