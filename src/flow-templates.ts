// The flows the Hive ships (#368): a template plus its options gives a plain Flow, copied into the Comb when applied, and nothing records where
// it came from. Pure and Node-free: the boot (starting-config.ts), the tour and Settings build from this one definition.
import {
  CHANGES_REQUESTED_PROMPT, CI_FAILED_PROMPT, CODE_REVIEW_FOCUS, DEV_PROMPT, EVALUATE_RUBRIC, EXPLORATORY_DEV_PROMPT, PLAN_PROMPT, REJECTED_PROMPT,
  SCREENS_READY_PROMPT, SECURITY_REVIEW_FOCUS, SPEC_PROMPT, SPEC_SCREENS_PROMPT, UI_DESIGN_PROMPT,
} from './flow-template-prompts.js';
import { END, WAIT_CONDITIONS, type AgentId, type Flow, type ItemAction, type SourceAction, type Stage, type Transition } from './types.js';

export type TemplateId = 'delivery' | 'exploratory' | 'discovery';
export type TemplateStage = 'spec' | 'uiDesign' | 'plan' | 'dev' | 'ci' | 'evaluate' | 'review' | 'done';
export type DoneChoice = 'delete' | 'rest' | 'none';

/** One stage's columns at one source: whose tasks enter it, and where the source moves a task that arrives. */
export interface StageColumns { from: string[]; move?: string }
/** One source's choices. Kept for a stage an option hides, and ignored while it is hidden. */
export interface TemplateSource {
  columns: Partial<Record<TemplateStage, StageColumns>>;
  end?: ItemAction['type']; // what the source does as the task leaves the flow; absent = nothing
}
export interface TemplateOptions {
  uiDesign: boolean; ci: boolean; evaluate: boolean; reviews: boolean; merge: boolean; // delivery only
  done: DoneChoice;
  after: string; // with done "delete": '' = at once, else DURATION; kept while another choice is picked
  sources: Record<string, TemplateSource>; // by the caller's source key, which the builder never reads
}
export interface TemplateContext { name: string; taken: readonly string[]; agent: AgentId } // taken: the other flows' stage names
export interface FlowTemplate { id: TemplateId; build?(options: TemplateOptions, context: TemplateContext): Flow } // no build = soon

export const STAGE_NAME: Record<TemplateStage, string> = { spec: 'Spec', uiDesign: 'UI Design', plan: 'Plan', dev: 'Dev', ci: 'CI', evaluate: 'Evaluate', review: 'In Review', done: 'Done' };
const FIRST_NUMBER = 2;
const THRESHOLD = 7;
const MAX_TRIES = 2;

// An arrow between two of the template's stages; `back` continues the destination's own session, whose name is known only once numbered
type Route = Omit<Transition, 'from' | 'to' | 'session' | 'sources'> & { from: TemplateStage; to: TemplateStage | typeof END; back?: true };

/** The options a template opens on. */
export const defaultOptions = (): TemplateOptions => ({ uiDesign: false, ci: true, evaluate: false, reviews: false, merge: false, done: 'delete', after: '12h', sources: {} });

/** The stages a template has under these options, in order; none for a soon one. */
export function templateStages(id: TemplateId, options: TemplateOptions): TemplateStage[] {
  const done: TemplateStage[] = options.done === 'none' ? [] : ['done'];
  if (id === 'discovery') return [];
  if (id === 'exploratory') return ['dev', 'review', ...done];
  const optional = (stage: TemplateStage, isOn: boolean): TemplateStage[] => (isOn ? [stage] : []);
  return ['spec', ...optional('uiDesign', options.uiDesign), 'plan', 'dev', ...optional('ci', options.ci), ...optional('evaluate', options.evaluate), 'review', ...done];
}

/** `name`, or with the first free number when another holds it: "Dev 2". */
export function freeName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name;
  let n = FIRST_NUMBER;
  while (taken.includes(`${name} ${n}`)) n += 1;
  return `${name} ${n}`;
}

/** Each present stage's name in the Comb: stage names are unique across every flow (#564). */
export const stageNames = (id: TemplateId, options: TemplateOptions, taken: readonly string[]): Partial<Record<TemplateStage, string>> =>
  Object.fromEntries(templateStages(id, options).map((stage) => [stage, freeName(STAGE_NAME[stage], taken)]));

type StageBody = Omit<Stage, 'name' | 'from' | 'onStart'>;

function evaluateBody(agent: AgentId): StageBody {
  return {
    action: 'evaluate', threshold: THRESHOLD, rubric: EVALUATE_RUBRIC, judge: { agent },
    reviewers: [{ agent, specializedAgent: 'hive:code-reviewer', focus: CODE_REVIEW_FOCUS }, { agent, specializedAgent: 'hive:security-reviewer', focus: SECURITY_REVIEW_FOCUS }],
  };
}

// What each stage runs. Plan and Dev resume the session before them
function stageBody(id: TemplateId, stage: TemplateStage, options: TemplateOptions, agent: AgentId): StageBody {
  const { uiDesign, done, after } = options;
  switch (stage) {
    case 'spec': return { prompt: uiDesign ? `${SPEC_PROMPT}\n\n${SPEC_SCREENS_PROMPT}` : SPEC_PROMPT, verdicts: ['bounded', 'plan', ...(uiDesign ? ['ui-design'] : [])] };
    case 'uiDesign': return { prompt: UI_DESIGN_PROMPT, specializedAgent: 'hive:designer', clearSession: true };
    case 'plan': return { prompt: PLAN_PROMPT, session: 'continue' };
    case 'dev': return id === 'exploratory' ? { prompt: EXPLORATORY_DEV_PROMPT } : { prompt: DEV_PROMPT, session: 'continue' };
    case 'ci': return { action: 'wait', conditions: ['ci'], ciChecks: 'required', rerunOnce: false, timeout: '15m' };
    case 'evaluate': return evaluateBody(agent);
    case 'review': return { action: 'wait', conditions: WAIT_CONDITIONS.filter((c) => c === 'approval' || (id === 'delivery' && ((c === 'reviews' && options.reviews) || (c === 'merge' && options.merge)))), onApprove: [] }; // #1240: as the form saves a stage that asks for approval
    case 'done': return done === 'rest' ? {} : { action: 'deleteActivity', ...(after === '' ? {} : { after }) };
  }
}

// The arrows out of one stage; `next` is the stage after it in the line, else the end. The ways back name Dev's session: the waits and the judge have none
function routesOf(id: TemplateId, stage: TemplateStage, next: TemplateStage | typeof END, options: TemplateOptions): Route[] {
  switch (stage) {
    case 'spec': return [
      { from: stage, to: 'plan', when: 'verdict', verdict: 'plan' }, { from: stage, to: 'dev', when: 'verdict', verdict: 'bounded' },
      ...(options.uiDesign ? [{ from: stage, to: 'uiDesign', when: 'verdict', verdict: 'ui-design' } as const] : []),
    ];
    case 'uiDesign': return [{ from: stage, to: 'spec', when: 'done', prompt: SCREENS_READY_PROMPT, back: true }];
    case 'plan': case 'dev': return [{ from: stage, to: next, when: 'done' }];
    case 'ci': return [{ from: stage, to: next, when: 'passed' }, { from: stage, to: 'dev', when: 'ciFailed', prompt: CI_FAILED_PROMPT, maxTries: MAX_TRIES, back: true }];
    case 'evaluate': return [{ from: stage, to: next, when: 'verdict', verdict: 'passed' }, { from: stage, to: 'dev', when: 'verdict', verdict: 'failed', prompt: REJECTED_PROMPT, maxTries: MAX_TRIES, back: true }];
    case 'review': return [
      { from: stage, to: next, when: 'passed' }, { from: stage, to: 'dev', when: 'feedback', back: true },
      ...(id === 'delivery' && options.reviews ? [{ from: stage, to: 'dev', when: 'changesRequested', prompt: CHANGES_REQUESTED_PROMPT, back: true } as const] : []),
    ];
    case 'done': return options.done === 'rest' ? [] : [{ from: stage, to: END, when: 'done' }]; // a stage with no action never fires an exit
  }
}

// One value per source that has one, as the config keys them; no source, no key
function perSource<T>(sources: TemplateOptions['sources'], pick: (source: TemplateSource) => T | undefined): Record<string, T> | undefined {
  const entries = Object.entries(sources).flatMap(([key, source]): [string, T][] => {
    const value = pick(source);
    return value === undefined ? [] : [[key, value]];
  });
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

const movesInto = (sources: TemplateOptions['sources'], stage: TemplateStage): Record<string, SourceAction[]> | undefined =>
  perSource(sources, ({ columns }) => {
    const column = columns[stage]?.move;
    return column === undefined ? undefined : [{ type: 'move', column }];
  });

const columnsOf = (sources: TemplateOptions['sources'], stage: TemplateStage): Stage['from'] =>
  perSource(sources, ({ columns }) => {
    const from = columns[stage]?.from ?? [];
    return from.length === 0 ? undefined : from;
  }) ?? {};

const endsWith = (sources: TemplateOptions['sources']): Record<string, SourceAction[]> | undefined =>
  perSource(sources, ({ end }) => (end === undefined ? undefined : [{ type: end }]));

/** The flow a template gives under these options; throws for a soon one, which the catalog never offers. */
export function buildFlow(id: TemplateId, options: TemplateOptions, { name, taken, agent }: TemplateContext): Flow {
  const present = templateStages(id, options);
  const first = present[0];
  if (first === undefined) throw new Error(`Flow template "${id}" has no flow yet`);
  const names = stageNames(id, options, taken);
  const nameOf = (stage: TemplateStage): string => names[stage] ?? STAGE_NAME[stage];
  // Nothing arrives at the first stage by a transition, save the way back from UI Design: its move is written when its agent starts
  const onStart = movesInto(options.sources, first);
  const stages = present.map((stage): Stage => ({
    name: nameOf(stage), from: columnsOf(options.sources, stage), ...stageBody(id, stage, options, agent), ...(stage === first && onStart && { onStart }),
  }));
  const transitions = present.flatMap((stage, i) => routesOf(id, stage, present[i + 1] ?? END, options)).map(({ from, to, back, ...route }): Transition => {
    if (to === END) {
      const ends = endsWith(options.sources);
      return { from: nameOf(from), to, ...route, ...(ends && { sources: ends }) };
    }
    const moves = to === first ? undefined : movesInto(options.sources, to);
    return { from: nameOf(from), to: nameOf(to), ...route, ...(back && { session: { continueOf: nameOf(to) } }), ...(moves && { sources: moves }) };
  });
  return { name, stages, transitions };
}

const template = (id: TemplateId): FlowTemplate => ({ id, build: (options, context) => buildFlow(id, options, context) });
/** The catalog, in its order. discovery is listed as soon: it has no builder yet. */
export const FLOW_TEMPLATES: readonly FlowTemplate[] = [template('delivery'), template('exploratory'), { id: 'discovery' }];
