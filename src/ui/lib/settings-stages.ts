import { flatten } from '../../flows.js';
import { destinationOf } from '../../stage-delete.js';
import { type HiveAction, rubricLines, SCORE_MAX } from '../../stage-agent.js';
import { DURATION, HIVE_SOURCE, inFlow, onSource } from '../../tasks.js';
import { type ActionSourceType, type AgentId, type ApproveAction, type CiChecks, DEFAULT_AGENT, type EvaluateRow, SOURCE_ACTIONS, type SourceAction, type SourceFields, isLeaving, type ItemAction, LEAVING_ACTIONS, type Flow, type OnMissing, type Stage, type StageAction, type Task, type WaitCondition } from '../../types.js';
import { t, tPlural } from '../i18n.js';
import { APPROVE_WORD, waitLine } from './flow-labels.js';
import type { FlowDraft } from './settings-flows.js';

// Settings › fluxo's stage editor (#515): the draft ↔ Stage edges and the action-list rules the entra / executa / sai blocks offer, out of
// settings-form.ts, as settings-rules.ts and settings-commands.ts are.

// commands / stopOnFailure / onMissing (#755): a commands stage's names in run order, its switch and what a missing line does; ciChecks / checks /
// rerunOnce / timeout (#834): which checks a wait counts, its list, its switch and its wait ('' = no limit). Each kept as typed while another
// action is picked, sent only with its own action. queueTimeout (#598): its queue limit ('' = no limit).
// savedName (#861): the name the stage was loaded with, absent on a new one: what a rename is read from; never sent
// takes (#368): the saved names of the stages a template replaced whose tasks go to this one; sent inverted, as stageMoves
// id: a per-stage React key, never sent. from / onStart are keyed by source row id (#180): a name the user is still typing never
// splits an entry. onStart holds an ordered list per row (#515).
// verdicts (#134): a prompt stage's own, in order
// conditions / reviewsExcept (#1181, #1184): a wait stage's conditions, in WAIT_CONDITIONS order, and the repositories its reviews leave out
// refusedCheck / refusedRepository (#1187): what their typed lists refused, still typed; '' = none. Here and not in the field, so a save is
// refused while another stage is open; never sent
// skill (#710): a skill stage's bare skill name, '' = none picked yet; specializedAgent: hive:<name>, '' = none
// reviewers / judge / threshold / rubric (#877): an evaluate stage's rows, its threshold as typed and its rubric
// flow (#565): its FlowDraft's id; the draft's lists stay flat
// clearSession (#494): the stage forgets its run's session when a transition takes the task out; kept as typed, sent only on a stage that runs an agent
// createsTasks / merges (#1240): what approving does, kept as picked while the stage asks for no approval, sent only when it does
export interface StageDraft { id: string; flow: string; name: string; session: 'new' | 'continue'; model: string; agent: '' | AgentId; from: Record<string, string[]>; onStart: Record<string, SourceAction[]>; verdicts: string[]; prompt: string; skill: string; specializedAgent: string; action: '' | StageAction; after: string; approval: boolean; handoff: boolean; clearSession: boolean; maxWorkers: string; commands: string[]; stopOnFailure: boolean; onMissing: OnMissing; ciChecks: CiChecks; checks: string[]; rerunOnce: boolean; timeout: string; queueTimeout: string; conditions: WaitCondition[]; reviewsExcept: string[]; refusedCheck: string; refusedRepository: string; reviewers: EvaluateRowDraft[]; judge: EvaluateRowDraft; threshold: string; rubric: string; savedName?: string; takes: string[]; createsTasks: boolean; merges: boolean }
/** One reviewer or the judge as the form edits it (#877): '' = absent model / specialized agent; focus unused on the judge. id: a React key, never sent. */
export interface EvaluateRowDraft { id: string; agent: AgentId; model: string; specializedAgent: string; focus: string }
/** What a stage's maps are keyed against: a source row's id and its name as typed. */
export interface StageRow { id: string; name: string }

/** A source row of Settings › fluxo (#180): its draft id, its shown name, its type (what it can do, #286) and its loaded columns. */
export interface StageSource { id: string; name: string; type: ActionSourceType; options: string[] }

/** The hive source as a row of the action tables (#1086): keyed and named HIVE_SOURCE, as the config keys it; close only, and no column. */
export const HIVE_ROW: StageSource = { id: HIVE_SOURCE, name: HIVE_SOURCE, type: 'hive', options: [] };

/** Settings › fluxo's source rows (#180): each source as typed, an unnamed one as its place, then the hive source's while it is on (#1086). */
export function stageSources(rows: readonly { id: string; name: string; type: SourceFields['type'] }[], options: Record<string, string[]>, hiveSource: boolean): StageSource[] {
  const sources = rows.map((b, i): StageSource => ({ id: b.id, name: b.name.trim() || `#${i + 1}`, type: b.type, options: options[b.id] ?? [] }));
  return hiveSource ? [...sources, HIVE_ROW] : sources;
}

const META_WORD_MAX = 24;

export const emptyRow = (agent: AgentId): EvaluateRowDraft => ({ id: crypto.randomUUID(), agent, model: '', specializedAgent: '', focus: '' });
const rowDraft = (r: EvaluateRow): EvaluateRowDraft => ({ id: crypto.randomUUID(), agent: r.agent, model: r.model ?? '', specializedAgent: r.specializedAgent ?? '', focus: r.focus ?? '' });
const rowFrom = (r: EvaluateRowDraft): EvaluateRow => ({ agent: r.agent, ...optional('model', r.model), ...optional('specializedAgent', r.specializedAgent) });
// #475, #877: a stage holding a worker sends its cap: a prompt, a skill or an evaluate stage
const capKey = (c: StageDraft): Partial<Stage> => (c.maxWorkers.trim() === '' ? {} : { maxWorkers: Number(c.maxWorkers.trim()) });

// #1187: what a new wait starts with, as the design draws it; merge starts off
const NEW_WAIT: readonly WaitCondition[] = ['approval', 'ci', 'reviews'];

export const emptyStage = (flow: string, defaultAgent: AgentId = DEFAULT_AGENT): StageDraft => ({ id: crypto.randomUUID(), flow, name: '', takes: [], session: 'new', model: '', agent: '', from: {}, onStart: {}, verdicts: [], conditions: [...NEW_WAIT], reviewsExcept: [], refusedCheck: '', refusedRepository: '', prompt: '', skill: '', specializedAgent: '', action: '', after: '', approval: false, handoff: false, clearSession: false, maxWorkers: '', commands: [], stopOnFailure: true, onMissing: 'fail', ciChecks: 'required', checks: [], rerunOnce: false, timeout: '60m', queueTimeout: '30m', reviewers: [], judge: emptyRow(defaultAgent), threshold: '7', rubric: '', createsTasks: false, merges: false });

/** A number field's text: 0 or absent = no limit = empty. */
export const numberField = (n?: number): string => (n ? String(n) : '');
export const isNonNegativeInt = (text: string): boolean => /^\d+$/.test(text.trim());
export const isEmptyOrNonNegativeInt = (text: string): boolean => text.trim() === '' || isNonNegativeInt(text);
export const isEmptyOrDuration = (text: string): boolean => text.trim() === '' || DURATION.test(text.trim());
/** A limit field as a number: empty or 0 = no limit = undefined. */
export const limitFrom = (text: string): number | undefined => (isNonNegativeInt(text) && Number(text) > 0 ? Number(text) : undefined);
/** A trimmed text under `key`, or no key at all when it is blank: hive.config.json never holds an empty optional. */
export const optional = <K extends string>(key: K, value: string): { [P in K]?: string } => (value.trim() === '' ? {} : { [key]: value.trim() }) as { [P in K]?: string };

// A saved map keyed by source name, keyed by row id for the draft (#180); an entry naming no row is dropped. The hive source's row comes along
// (#1086): HIVE_ROW is keyed by its name, and a `from` map never holds it, since the parser refuses it there
export const byRow = <T>(map: Record<string, T> | undefined, rows: readonly StageRow[]): Record<string, T> =>
  Object.fromEntries([...rows, HIVE_ROW].flatMap((r) => { const value = onSource(map, r.name); return value === undefined ? [] : [[r.id, value]]; }));

/** One source row's entry of a draft map set to `value`, or dropped when it is undefined; a new map either way. */
export const withEntry = <T>(map: Record<string, T>, key: string, value: T | undefined): Record<string, T> => {
  const { [key]: _dropped, ...rest } = map;
  return value === undefined ? rest : { ...rest, [key]: value };
};

// #1183: a wait checking ci is the one stage with the CI keys
export const readsCi = (c: { action?: string; conditions?: readonly string[] }): boolean => c.action === 'wait' && (c.conditions ?? []).includes('ci');

export const stageDraft = (c: Stage, rows: StageRow[], flow: string, defaultAgent: AgentId = DEFAULT_AGENT): StageDraft => ({
  id: crypto.randomUUID(), flow, name: c.name, savedName: c.name, takes: [], session: c.session ?? 'new', model: c.model ?? '', agent: c.agent ?? '', // '' = the default agent (#516)
  from: byRow(c.from, rows), onStart: byRow(c.onStart, rows), verdicts: c.verdicts ?? [], prompt: c.prompt ?? '', skill: c.skill ?? '', specializedAgent: c.specializedAgent ?? '', // #710
  action: c.action ?? '', after: c.after ?? '', approval: c.approval === true, handoff: c.handoff === true, // #692
  clearSession: c.clearSession === true, // #494
  maxWorkers: c.maxWorkers === undefined ? '' : String(c.maxWorkers), // #475: not numberField, which reads 0 as empty; 0 here is a cap
  commands: c.commands ?? [], stopOnFailure: c.stopOnFailure ?? true, onMissing: c.onMissing ?? 'fail', // #755: the form starts the switch on and onMissing on fail; the file has no default
  ciChecks: c.ciChecks ?? 'required', checks: c.checks ?? [], rerunOnce: c.rerunOnce ?? false, // #834: the form starts on required with the switch off
  timeout: readsCi(c) ? c.timeout ?? '' : '60m', // #834: a saved wait with no key has no limit; a stage turned into one starts on 60m
  queueTimeout: readsCi(c) ? c.queueTimeout ?? '' : '30m', // #598: a saved wait with no key has no queue limit; a stage turned into one starts on 30m
  conditions: c.conditions ?? [...NEW_WAIT], // #1187: a stage turned into a wait starts on the defaults
  reviewsExcept: c.reviewsExcept ?? [], refusedCheck: '', refusedRepository: '',
  reviewers: (c.reviewers ?? []).map(rowDraft), judge: c.judge === undefined ? emptyRow(defaultAgent) : rowDraft(c.judge),
  threshold: c.threshold === undefined ? '7' : String(c.threshold), rubric: c.rubric ?? '', // #877: the form starts on 7, as the handoff draws it
  createsTasks: c.onApprove?.includes('createTasks') === true, merges: c.onApprove?.includes('merge') === true, // #1240
});

/** What approving the stage does (#1240), in APPROVE_ACTIONS order: none on a stage that asks for no approval. */
export const draftApproveActions = (c: StageDraft): ApproveAction[] =>
  (c.action === 'wait' ? c.conditions.includes('approval') : isAgentDraft(c) && c.approval) ? [...(c.createsTasks ? ['createTasks' as const] : []), ...(c.merges ? ['merge' as const] : [])] : [];

const ciKeys = (c: StageDraft): Partial<Stage> =>
  ({ ciChecks: c.ciChecks, ...(c.ciChecks === 'list' ? { checks: c.checks } : {}), rerunOnce: c.rerunOnce, ...optional('timeout', c.timeout), ...optional('queueTimeout', c.queueTimeout) });

// #755, #834: each action sends its own keys only; parseStage refuses the others
function actionKeys(c: StageDraft, action: HiveAction): Partial<Stage> {
  if (action === 'evaluate') { // #877: the rows' picks, the reviewers' focus trimmed; an empty one is badEvaluation's to refuse
    return { action, reviewers: c.reviewers.map((r) => ({ ...rowFrom(r), focus: r.focus.trim() })), judge: rowFrom(c.judge), threshold: Number(c.threshold.trim()), rubric: c.rubric, ...capKey(c) };
  }
  if (action === 'commands') return { action, commands: c.commands, stopOnFailure: c.stopOnFailure, onMissing: c.onMissing };
  const isExcepting = action === 'wait' && c.conditions.includes('reviews') && c.reviewsExcept.length > 0; // #1184: the parser refuses an empty list
  // #1240: written even when empty, so migrateOnApprove never turns back on what was turned off
  const asks = action === 'wait' && c.conditions.includes('approval');
  return { action, ...(action === 'wait' ? { conditions: c.conditions } : {}), ...(asks ? { onApprove: draftApproveActions(c) } : {}), ...(isExcepting ? { reviewsExcept: c.reviewsExcept } : {}), ...(readsCi(c) ? ciKeys(c) : {}) };
}

/** A draft map keyed by row id as the config's, keyed by the rows' trimmed names in row order (#180), the hive source's last (#1086); a removed
 * row's entry and an empty list are left out (#515). */
export const named = <T>(map: Record<string, T[]>, rows: readonly StageRow[]): Record<string, T[]> =>
  Object.fromEntries([...rows, HIVE_ROW].flatMap((r) => ((map[r.id]?.length ?? 0) === 0 ? [] : [[r.name.trim(), map[r.id]]])));

// The keys of a stage that runs an agent (#710): its session, model, agent, specialized agent, approval, worker cap, handoff (#692) and its own
// verdicts (#134). runs: a prompt typed or a skill: only then a handoff or a specialized agent, which the parser refuses on a stage that runs nothing
const agentKeys = (c: StageDraft, runs: boolean): Partial<Stage> => ({
  ...(c.session === 'continue' ? { session: 'continue' as const } : {}), ...optional('model', c.model), ...(c.agent === '' ? {} : { agent: c.agent }),
  ...(c.approval ? { approval: true as const, onApprove: draftApproveActions(c) } : {}), ...capKey(c), // #475: a delete activity stage runs no worker, so it sends no cap
  ...(c.handoff && c.session !== 'continue' && runs ? { handoff: true as const } : {}), // #692: off under continue or with nothing to run
  ...(c.clearSession && runs ? { clearSession: true as const } : {}), // #494: a stage that runs nothing has no run's session to clear
  ...(runs ? optional('specializedAgent', c.specializedAgent) : {}),
  ...(c.verdicts.length === 0 ? {} : { verdicts: c.verdicts }),
});
const promptKeys = (c: StageDraft): Partial<Stage> => ({ ...agentKeys(c, c.prompt.trim() !== ''), ...optional('prompt', c.prompt) });
// #710: a skill stage's skill is chosen, not typed: every key but prompt; an empty skill is validateSettings' to refuse
const skillKeys = (c: StageDraft): Partial<Stage> => ({ action: 'skill', ...optional('skill', c.skill), ...agentKeys(c, true) });

// Absent keys stay absent (never an explicit undefined), so hive.config.json stays clean; the server validates the rest
export const stageFrom = (c: StageDraft, rows: StageRow[]): Stage => {
  const run = c.action === 'skill' ? skillKeys(c) : c.action !== '' ? actionKeys(c, c.action) : promptKeys(c);
  const onStart = named(c.onStart, rows);
  return { name: c.name.trim(), from: named(c.from, rows), ...(Object.keys(onStart).length === 0 ? {} : { onStart }), ...run, ...optional('after', c.after) };
};

// #515: what one sai cell may still take. One of each type, so one move at most; no leaving action on start (the worker still runs on the
// task) and only one per list. The parser holds the same rules; the form only offers what passes them.
export function addableActions(list: readonly SourceAction[], type: ActionSourceType, columns: readonly string[], onStart: boolean): SourceAction[] {
  const has = (t: SourceAction['type']): boolean => list.some((a) => a.type === t);
  const leavingIn = list.some(isLeaving);
  const moves: SourceAction[] = has('move') ? [] : columns.map((column) => ({ type: 'move', column }));
  const others = SOURCE_ACTIONS[type].filter((t): t is ItemAction['type'] => t !== 'move' && !has(t) && !(LEAVING_ACTIONS.includes(t) && (onStart || leavingIn)));
  return [...moves, ...others.map((t): ItemAction => ({ type: t }))];
}

/** The list with `action` added (#515): before a leaving action already last, so it stays last. */
export function withAction(list: readonly SourceAction[], action: SourceAction): SourceAction[] {
  const last = list.at(-1);
  return last !== undefined && isLeaving(last) && !isLeaving(action) ? [...list.slice(0, -1), action, last] : [...list, action];
}
export const withoutAction = (list: readonly SourceAction[], index: number): SourceAction[] => list.filter((_, i) => i !== index);

/** An action as its chip and menu read it (#515); the hive source's close closes the task, not an issue (#1086). */
export const actionLabel = (a: SourceAction, type: ActionSourceType): string =>
  (a.type === 'move' ? t('settings.stages.finish.move', { column: a.column }) : t(a.type === 'close' && type === 'hive' ? 'settings.stages.finish.closeTask' : `settings.stages.finish.${a.type}`));

/** A stage whose action is an agent's (#710): a prompt stage, its prompt typed or still blank, or a skill stage. What shows the run fields, the
 * verdicts editor and the handoff, and what a transition's session may continue. */
export const isAgentDraft = (stage: StageDraft): boolean => stage.action === 'skill' || stage.action === '';

const agentOfDraft = (stage: StageDraft, defaultAgent: AgentId): AgentId => (stage.agent === '' ? defaultAgent : stage.agent);

/** Whether a stage may continue the previous session (#710): some earlier stage in the fill order runs an agent, the same one, so a task
 * reaches it with a session of that agent to resume. Never the first stage, never the first stage of its agent. */
export function canContinueSession(stages: readonly StageDraft[], index: number, defaultAgent: AgentId): boolean {
  const stage = stages[index];
  if (stage === undefined || !isAgentDraft(stage)) return false;
  const agent = agentOfDraft(stage, defaultAgent);
  return stages.slice(0, index).some((s) => isAgentDraft(s) && agentOfDraft(s, defaultAgent) === agent);
}

/** The first agent stage left on continue with no session to resume (canContinueSession), or -1. */
export const orphanContinue = (stages: readonly StageDraft[], defaultAgent: AgentId): number =>
  stages.findIndex((s, i) => isAgentDraft(s) && s.session === 'continue' && !canContinueSession(stages, i, defaultAgent));

/** A stage chip's last line (#1240): what approving it does, or that it only waits for one; none on a stage nobody approves, or a wait whose
 * conditions line already says it. */
export function approveMeta(s: StageDraft): string | undefined {
  const actions = draftApproveActions(s);
  if (actions.length > 0) return t(actions.length > 1 ? 'settings.stages.meta.createAndMerge' : APPROVE_WORD[actions[0]]);
  return isAgentDraft(s) && s.approval ? t('wait.cond.approval') : undefined;
}

/** A stage chip's second line (#515): what the stage does, or the agent it runs (#516) and the prompt's first word. */
export function stageMeta(s: StageDraft, defaultAgent: AgentId): string {
  if (s.action === 'deleteActivity') return t('settings.stages.meta.deleteActivity');
  if (s.action === 'wait') return waitLine(s.conditions); // #1187
  if (s.action === 'commands') return s.commands.length > 0 ? s.commands.join(', ') : t('settings.stages.action.commands'); // #755: what it runs
  // #710: the agent and the skill, as a prompt stage's reads the agent and its first word
  if (s.action === 'skill') return `${s.agent === '' ? defaultAgent : s.agent} · ${s.skill === '' ? t('settings.stages.action.skill') : s.skill}`;
  if (s.action === 'evaluate') return s.reviewers.length === 0 ? t('settings.stages.meta.judge') : tPlural('settings.stages.meta.evaluate', s.reviewers.length, { n: s.reviewers.length }); // #877
  const prompt = s.prompt.trim();
  if (prompt === '') return t('settings.stages.meta.show');
  const word = prompt.split(/\s+/)[0].replace(/^\/+/, '').slice(0, META_WORD_MAX);
  return `${s.agent === '' ? defaultAgent : s.agent} · ${word}`;
}

// #515: the entry multi-select spans every source, so a value carries its row id and its column. Row ids are UUIDs (no ':'), so the first
// ':' splits and a column holding one survives.
export const entryKey = (rowId: string, column: string): string => `${rowId}:${column}`;
// Only the current rows' entries: a removed source's would read as a bare column that no longer feeds the stage.
export const entryKeys = (from: Record<string, string[]>, rows: readonly StageRow[]): string[] =>
  rows.flatMap((r) => (from[r.id] ?? []).map((c) => entryKey(r.id, c)));

const splitKey = (key: string): [string, string] => {
  const at = key.indexOf(':');
  return [key.slice(0, at), key.slice(at + 1)];
};

export function fromKeys(keys: readonly string[]): Record<string, string[]> {
  const split = keys.map(splitKey);
  const rows = [...new Set(split.map(([row]) => row))];
  return Object.fromEntries(rows.map((row) => [row, split.flatMap(([r, column]) => (r === row ? [column] : []))]));
}

/** An entry as the multi-select shows it: "source · column", an unnamed source as its place (#n). */
export function entryLabel(key: string, rows: readonly StageRow[]): string {
  const [row, column] = splitKey(key);
  const index = rows.findIndex((r) => r.id === row);
  const name = index === -1 ? '' : rows[index].name.trim() || `#${index + 1}`;
  return name === '' ? column : `${name} · ${column}`;
}

/** The stages loaded under another name (#861): saved name → trimmed new name. A new stage renames nothing. */
export const stageRenamesFrom = (drafts: readonly StageDraft[]): Record<string, string> =>
  Object.fromEntries(drafts.flatMap((d) => (d.savedName === undefined || d.name.trim() === d.savedName ? [] : [[d.savedName, d.name.trim()]])));

/** Where the stages a template replaced send their tasks (#368): saved name → the destination's trimmed name, what a save sends as stageMoves. */
export const stageMovesFrom = (drafts: readonly StageDraft[]): Record<string, string> =>
  Object.fromEntries(drafts.flatMap((d) => d.takes.map((name) => [name, d.name.trim()])));

/** How many tasks a save's deleted stages send to one stage (#861). */
export interface StageMove { stage: string; n: number }

/** Where a save's deleted stages send their tasks (#861), per destination, under the new names: `saved` is the config's flows, `next` the ones
 * the save sends; [] when no deleted stage holds a task. The reducer's own rule, so the confirmation says what the save will do. A stage whose
 * destination the user already chose (#368) is left out: its tasks are not asked about twice. */
export function deletionMoves(drafts: readonly StageDraft[], saved: readonly Flow[], next: readonly Flow[], tasks: readonly Task[]): StageMove[] {
  const renames = stageRenamesFrom(drafts);
  const kept = new Set(drafts.flatMap((d) => [...d.takes, ...(d.savedName === undefined ? [] : [d.savedName])]));
  const renamed = (name: string): string => (Object.hasOwn(renames, name) ? renames[name] : name);
  const old = saved.map((f) => ({ ...f, stages: f.stages.map((s) => ({ ...s, name: renamed(s.name) })) }));
  const savedStages = flatten(saved).stages;
  const destinations = tasks.flatMap((task) => {
    if (!inFlow(task) || kept.has(task.stage) || !savedStages.some((s) => s.name === task.stage)) return [];
    const to = destinationOf(task, task.stage, old, next);
    return to === undefined ? [] : [to.name];
  });
  return [...new Set(destinations)].map((stage) => ({ stage, n: destinations.filter((d) => d === stage).length }));
}

/** The deletion confirmation's text (#861): one line per destination. */
export const deletionMessage = (moves: readonly StageMove[]): string =>
  [t('settings.stages.deleteMoves.message'), ...moves.map((m) => tPlural('settings.stages.deleteMoves.move', m.n, { n: m.n, stage: m.stage }))].join('\n');

/** An evaluate stage the parser would refuse (#877): a reviewer with no focus, a threshold off 0..10 or not whole, a rubric with no dimension. */
export const badEvaluation = (c: StageDraft): boolean =>
  c.action === 'evaluate' && (c.reviewers.some((r) => r.focus.trim() === '') || !/^\d+$/.test(c.threshold.trim()) || Number(c.threshold.trim()) > SCORE_MAX || rubricLines(c.rubric).length === 0);

/** The name of the other flow already holding stage `id`'s trimmed name (#565): stage names are unique across the comb (#564 decision 4), and the
 * parser refuses the clash, so the name field says why before the save. */
export function stageNameClash(stages: readonly StageDraft[], flows: readonly FlowDraft[], id: string): string | undefined {
  const stage = stages.find((s) => s.id === id);
  const name = stage?.name.trim() ?? '';
  if (stage === undefined || name === '') return undefined;
  const other = stages.find((s) => s.flow !== stage.flow && s.name.trim() === name);
  return other && flows.find((f) => f.id === other.flow)?.name.trim();
}

/** How many tasks sit in the saved flow named `flowName` (#565): what excluir fluxo refuses over. A flow the config does not have holds none. */
export function flowTaskCount(flowName: string, savedFlows: readonly Flow[], tasks: readonly Task[]): number {
  const flow = savedFlows.find((f) => f.name === flowName);
  return flow === undefined ? 0 : tasks.filter((task) => flow.stages.some((s) => s.name === task.stage)).length;
}
