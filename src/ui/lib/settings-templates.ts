import { STAGE_NAME, stageNames, templateStages, type StageColumns, type TemplateId, type TemplateOptions, type TemplateSource, type TemplateStage } from '../../flow-templates.js';
import type { Flow } from '../../types.js';
import type { SettingsDraft } from './settings-form.js';
import { type FlowsDraft, scopedFlow, withFlowEdit } from './settings-flows.js';
import { type StageDraft, stageDraft } from './settings-stages.js';
import type { EntryDraft } from './setup-source-task-props.js';
import { type TransitionDraft, transitionDraft } from './settings-transitions.js';

// A flow template applied to the settings draft (#368): added as a new flow, or put in the place of one flow's stages. The built flow is keyed by
// source row id, as the stage drafts are, so an unnamed source loses nothing. Pure: both Settings and the tour apply through here.

type Keyed = Pick<StageDraft, 'id' | 'savedName'>;

// The built flow as drafts; `kept` gives a stage the id and saved name it takes over, else it is a new one
function drafted(draft: SettingsDraft, flowId: string, flow: Flow, kept: ReadonlyMap<string, Keyed> = new Map()): { stages: StageDraft[]; transitions: TransitionDraft[] } {
  const rows = draft.sources.map(({ id }) => ({ id, name: id }));
  const stages = flow.stages.map((stage): StageDraft => {
    const { savedName: _name, ...fresh } = stageDraft(stage, rows, flowId, draft.defaultAgent);
    return { ...fresh, ...kept.get(stage.name) };
  });
  return { stages, transitions: flow.transitions.map((transition) => transitionDraft(transition, stages, rows)) };
}

/** The template as a flow of its own, last. Its tasks are none, so no stage has a saved name. */
export function withTemplateAdded(draft: SettingsDraft, flow: Flow): { id: string; patch: FlowsDraft } {
  const id = crypto.randomUUID();
  const { stages, transitions } = drafted(draft, id, flow);
  return { id, patch: { flows: [...draft.flows, { id, name: flow.name }], stages: [...draft.stages, ...stages], transitions: [...draft.transitions, ...transitions] } };
}

// What each new stage takes over, by its name: the flow's stage of that name as it was loaded, else as it is called now; else the saved stage of
// that name, which an earlier replace in this draft took out and this one brings back
function takenOver(draft: FlowsDraft, flowId: string, flow: Flow, saved: Flow | undefined): Map<string, Keyed> {
  const old = scopedFlow(draft, flowId).stages;
  return new Map(flow.stages.flatMap(({ name }): [string, Keyed][] => {
    const match = old.find((s) => s.savedName === name) ?? old.find((s) => s.savedName === undefined && s.name.trim() === name);
    const isBack = match?.savedName === undefined && saved?.stages.some((s) => s.name === name) === true && !draft.stages.some((s) => s.savedName === name);
    if (match === undefined && !isBack) return [];
    return [[name, { id: match?.id ?? crypto.randomUUID(), ...(isBack ? { savedName: name } : match?.savedName === undefined ? {} : { savedName: match.savedName }) }]];
  }));
}

/** The saved flow's stages that no stage of the template takes over: the ones whose tasks need a destination. */
export function vanishedStages(draft: FlowsDraft, flowId: string, flow: Flow, saved: Flow | undefined): string[] {
  const kept = new Set([...takenOver(draft, flowId, flow, saved).values()].map((k) => k.savedName));
  return (saved?.stages ?? []).map((s) => s.name).filter((name) => !kept.has(name));
}

/** The template in the place of one flow's stages, the flow keeping its name. `moves`: a vanished stage's saved name → the new stage its tasks go
 * to; the ones left out go to the first. Every switchAt and entry on a stage that goes follows its tasks. */
export function withTemplateReplaced(draft: SettingsDraft, flowId: string, flow: Flow, moves: Readonly<Record<string, string>>, saved: Flow | undefined): Pick<SettingsDraft, 'stages' | 'transitions' | 'sources'> {
  const old = scopedFlow(draft, flowId).stages;
  const next = drafted(draft, flowId, flow, takenOver(draft, flowId, flow, saved));
  const first = flow.stages[0].name;
  const destination = (name: string): string => (Object.hasOwn(moves, name) ? moves[name] : first);
  const vanished = vanishedStages(draft, flowId, flow, saved);
  const stages = next.stages.map((s) => ({ ...s, takes: vanished.filter((name) => destination(name) === s.name) }));
  const idNow = (id: string): string => {
    const gone = old.find((s) => s.id === id && !stages.some((n) => n.id === id));
    return gone === undefined ? id : stages.find((s) => s.name === destination(gone.savedName ?? gone.name.trim()))?.id ?? id;
  };
  const entryNow = (entry: EntryDraft): EntryDraft => (entry?.stageId === undefined ? entry : { ...entry, stageId: idNow(entry.stageId) });
  const sources = draft.sources.map((row) => ({
    ...row, switchAt: idNow(row.switchAt),
    taskProps: {
      defaults: { ...row.taskProps.defaults, entry: entryNow(row.taskProps.defaults.entry) },
      rules: row.taskProps.rules.map((rule) => (rule.set.entry === undefined ? rule : { ...rule, set: { ...rule.set, entry: entryNow(rule.set.entry) } })),
    },
  }));
  return { ...withFlowEdit(draft, flowId, { stages, transitions: next.transitions }), sources };
}

const ALL_ON: Pick<TemplateOptions, 'uiDesign' | 'ci' | 'evaluate' | 'done'> = { uiDesign: true, ci: true, evaluate: true, done: 'delete' };
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The columns a source's row is known to have without asking it: the ones the draft's stages read. */
export const citedColumns = (draft: FlowsDraft, rowId: string): string[] => [...new Set(draft.stages.flatMap((s) => s.from[rowId] ?? []))];

interface Seed { id: TemplateId; options: TemplateOptions; names: ReturnType<typeof stageNames>; replaced: readonly StageDraft[]; others: readonly StageDraft[] }

const readBy = (stages: readonly StageDraft[], rowId: string): string[] => stages.flatMap((s) => s.from[rowId] ?? []);
const columnsOf = ({ columns }: TemplateSource, stages: readonly TemplateStage[]): string[] => stages.flatMap((stage) => columns[stage]?.from ?? []);

// One source's prefilled columns: a stage the replaced flow also has keeps its own; a new one reads the column of its name; and a column only the
// replaced flow read goes to the first stage, so no task leaves the listing. Hidden stages are seeded too, for the moment their option turns on
function seedSource(rowId: string, listed: readonly string[], { id, options, names, replaced, others }: Seed): TemplateSource {
  const isRead = readBy(replaced, rowId).length > 0; // a source the flow never read holds no choice of the user's to keep
  const keeper = (stage: TemplateStage): StageDraft | undefined => (isRead ? replaced.find((s) => (s.savedName ?? s.name.trim()) === names[stage]) : undefined);
  const all = templateStages(id, { ...options, ...ALL_ON });
  // A replaced flow can come before the others, and a column goes to the first stage that reads it: one of theirs is left to them
  const held = [...all.flatMap((stage) => keeper(stage)?.from[rowId] ?? []), ...(replaced.length > 0 ? readBy(others, rowId) : [])];
  const seeded = new Map(all.map((stage): [TemplateStage, StageColumns] => {
    const column = listed.find((c) => same(c, STAGE_NAME[stage]));
    const own = column === undefined || held.includes(column) ? [] : [column];
    const old = keeper(stage);
    return [stage, { from: old === undefined ? own : old.from[rowId] ?? [], ...(column === undefined ? {} : { move: column }) }];
  }));
  const present = templateStages(id, options);
  const placed = present.flatMap((stage) => seeded.get(stage)?.from ?? []);
  const left = [...new Set(readBy(replaced, rowId))].filter((c) => !placed.includes(c) && !readBy(others, rowId).includes(c));
  const entry = seeded.get(present[0]);
  if (entry !== undefined) seeded.set(present[0], { ...entry, from: [...entry.from, ...left] });
  return { columns: Object.fromEntries(seeded) };
}

/** What a template's stage names are numbered against: the other flows' stages, and the saved ones an earlier replace took out of them, since a
 * save refuses to move the tasks of a name the config still has. */
export const takenNames = (draft: FlowsDraft, flowId?: string): string[] =>
  draft.stages.filter((s) => s.flow !== flowId).flatMap((s) => [s.name.trim(), ...s.takes]);

/** The columns a template opens with, per source row: `columns` is what each source answered, `flowId` the flow it replaces, absent when it is added,
 * `taken` the names its stages are numbered against. */
export function seedSources(draft: SettingsDraft, id: TemplateId, options: TemplateOptions, columns: Readonly<Record<string, readonly string[]>>, flowId?: string, taken: readonly string[] = takenNames(draft, flowId)): TemplateOptions['sources'] {
  const seed: Seed = {
    id, options, names: stageNames(id, { ...options, ...ALL_ON }, taken),
    replaced: draft.stages.filter((s) => s.flow === flowId), others: draft.stages.filter((s) => s.flow !== flowId),
  };
  return Object.fromEntries(draft.sources.map((row) => [row.id, seedSource(row.id, columns[row.id] ?? citedColumns(draft, row.id), seed)]));
}

/** An edited source when its stages change after the edit: a column the replaced flow read in a stage that is now off goes to the first stage, as
 * the prefill does, so its tasks stay in the listing. */
export function withHiddenColumns(draft: FlowsDraft, id: TemplateId, options: TemplateOptions, rowId: string, source: TemplateSource, flowId?: string): TemplateSource {
  const present = templateStages(id, options);
  const hidden = (Object.keys(source.columns) as TemplateStage[]).filter((stage) => !present.includes(stage));
  const old = readBy(draft.stages.filter((s) => s.flow === flowId), rowId);
  const placed = [...columnsOf(source, present), ...readBy(draft.stages.filter((s) => s.flow !== flowId), rowId)];
  const left = [...new Set(columnsOf(source, hidden))].filter((c) => old.includes(c) && !placed.includes(c));
  if (left.length === 0) return source;
  const entry = source.columns[present[0]];
  return { ...source, columns: { ...source.columns, [present[0]]: { ...entry, from: [...(entry?.from ?? []), ...left] } } };
}

/** An edit as it is kept: a stage that is off gives up the columns that were on screen, `shown`, so turning a stage on or off never brings back one
 * the user took out, nor reads one twice. */
export function editedSource(id: TemplateId, options: TemplateOptions, shown: TemplateSource, edited: TemplateSource): TemplateSource {
  const present = templateStages(id, options);
  const seen = [...columnsOf(shown, present), ...columnsOf(edited, present)];
  const columns = Object.fromEntries((Object.entries(edited.columns) as [TemplateStage, StageColumns][])
    .map(([stage, at]) => [stage, present.includes(stage) ? at : { ...at, from: at.from.filter((c) => !seen.includes(c)) }]));
  return { ...edited, columns };
}
