// What the dialog of Settings › flows › "+ flow" holds and makes (#368): the picked template, where it goes, and where the tasks of each stage a
// replace takes out go. Pure over the draft until `apply`.
import { useState } from 'react';
import { buildFlow, freeName, STAGE_NAME, stageNames, type TemplateOptions } from '../../flow-templates';
import type { Flow, Task } from '../../types';
import { useSourceColumns } from '@/hooks/use-source-columns';
import { useTemplateChoices } from '@/hooks/use-template-choices';
import { t } from '@/i18n';
import { enteringFlow, flowNameProblem, withNewFlow } from '@/lib/settings-flows';
import type { SettingsDraft } from '@/lib/settings-form';
import { citedColumns, takenNames, vanishedStages, withTemplateAdded, withTemplateReplaced } from '@/lib/settings-templates';
import { type CatalogPick, templateProblems, type TemplateSourceRow } from '@/lib/template-choices';

export type Target = 'add' | 'replace';
/** A stage that goes away and the tasks in it. */
export interface LeavingStage { stage: string; tasks: readonly Task[] }
export interface FlowTemplateInput {
  draft: SettingsDraft; open: string; // the flow on screen: the one "in place of" starts on
  columns: Readonly<Record<string, string[]>>; // per source row, the columns the page has read
  savedFlow(id: string): Flow | undefined; // a draft flow as it is in the file; none when it is new
  tasks: readonly Task[];
  onApply(patch: Partial<SettingsDraft>, flow: string): void;
}
/** What replacing a flow takes out: `vanished`, every saved stage that goes; `leaving`, those with tasks; `kept`, the stages with tasks that stay. */
export interface Replacement { flow: Flow; stages: readonly string[]; vanished: readonly string[]; leaving: LeavingStage[]; kept: string[] }

function replacementOf({ draft, savedFlow, tasks }: FlowTemplateInput, flowId: string, flow: Flow): Replacement {
  const saved = savedFlow(flowId);
  const inStage = (stage: string): Task[] => tasks.filter((task) => task.stage === stage);
  const vanished = vanishedStages(draft, flowId, flow, saved);
  const kept = (saved?.stages ?? []).map((s) => s.name).filter((name) => !vanished.includes(name) && inStage(name).length > 0);
  return { flow, stages: flow.stages.map((s) => s.name), vanished, kept, leaving: vanished.map((stage) => ({ stage, tasks: inStage(stage) })).filter((l) => l.tasks.length > 0) };
}

/** The draft's sources as the dialog shows them. */
export const sourceRows = (draft: SettingsDraft, columns: Readonly<Record<string, string[]>>, errors: Readonly<Record<string, string>>): TemplateSourceRow[] =>
  draft.sources.map((row) => ({ id: row.id, type: row.type, name: row.name.trim() || t('settings.source.unnamed'), columns: columns[row.id] ?? citedColumns(draft, row.id), error: errors[row.id] }));

const renamedStages = (pick: CatalogPick, options: TemplateOptions, taken: readonly string[]): string[] => {
  const own: readonly string[] = Object.values(STAGE_NAME);
  return pick === 'blank' ? [] : Object.values(stageNames(pick, options, taken)).filter((name) => !own.includes(name));
};

// The sources the other flows read: a replace leaves those fed, whatever the template reads
const fedByOthers = (draft: SettingsDraft, flowId: string): string[] =>
  draft.sources.map((row) => row.id).filter((id) => draft.stages.some((s) => s.flow !== flowId && (s.from[id]?.length ?? 0) > 0));

// What the user set: `flowId` is the flow to replace, `typed` a name of their own, `moves` a stage that goes → where its tasks go
function usePlace(open: string) {
  const [pick, setPick] = useState<CatalogPick>('delivery');
  const [wanted, setTarget] = useState<Target>('add');
  const [flowId, setFlow] = useState(open);
  const [typed, setTyped] = useState<string>();
  const [moves, setMoves] = useState<Record<string, string>>({});
  const target: Target = pick === 'blank' ? 'add' : wanted; // the empty flow is always a new one
  return { pick, setPick, target, setTarget, flowId, setFlow, typed, setTyped, moves, move: (stage: string, to: string) => setMoves((m) => ({ ...m, [stage]: to })) };
}

// The saved stages of the other flows that no draft stage carries, and any other stage a task is still in: a new stage of that name would take its
// tasks and the usage rules that name it
const strandedStages = ({ draft, savedFlow, tasks }: FlowTemplateInput, replacedId: string | undefined): string[] => {
  const namesOf = (id: string): string[] => savedFlow(id)?.stages.map((s) => s.name) ?? [];
  const own = replacedId === undefined ? [] : namesOf(replacedId);
  const inDraft = draft.stages.map((s) => s.savedName);
  const saved = [...draft.flows.flatMap((f) => namesOf(f.id)), ...tasks.flatMap((task) => task.stage ?? [])];
  return [...new Set(saved)].filter((stage) => !inDraft.includes(stage) && !own.includes(stage));
};

export function useFlowTemplate(input: FlowTemplateInput) {
  const { draft, savedFlow, onApply } = input;
  const place = usePlace(input.open);
  const { pick, flowId, typed, moves } = place;
  const replacedId = place.target === 'replace' ? flowId : undefined;
  const read = useSourceColumns(draft, input.columns);
  const taken = [...takenNames(draft, replacedId), ...strandedStages(input, replacedId)];
  const choices = useTemplateChoices(draft, read.columns, replacedId, taken);
  const options = choices.optionsOf(pick);
  const name = typed ?? (pick === 'blank' ? '' : freeName(pick, draft.flows.map((f) => f.name.trim())));
  const nameKey = flowNameProblem(name, draft.flows);
  const problems = templateProblems(pick, options, replacedId === undefined ? undefined : fedByOthers(draft, replacedId));
  const entering = replacedId === undefined ? undefined : enteringFlow(draft, replacedId)[0];
  const build = (): Flow => buildFlow(pick === 'blank' ? 'delivery' : pick, { ...options, after: options.after.trim() }, { name: name.trim(), taken, agent: draft.defaultAgent });
  const replacement = replacedId === undefined ? undefined : replacementOf(input, replacedId, build());
  const destinationOf = (stage: string): string => (replacement?.stages.includes(moves[stage]) ? moves[stage] : replacement?.stages[0] ?? '');
  const apply = (): void => {
    if (replacement !== undefined) {
      const to = Object.fromEntries(replacement.vanished.map((stage) => [stage, destinationOf(stage)]));
      onApply(withTemplateReplaced(draft, flowId, replacement.flow, to, savedFlow(flowId)), flowId);
      return;
    }
    const { id, patch } = pick === 'blank' ? withNewFlow(draft, name.trim(), draft.defaultAgent) : withTemplateAdded(draft, build());
    onApply(patch, id);
  };
  return {
    ...place, choices, options, taken, name, problems, entering, replacement, destinationOf, apply,
    rows: sourceRows(draft, read.columns, read.errors), renamed: renamedStages(pick, options, taken),
    nameError: nameKey === undefined || (typed === undefined && name === '') ? undefined : t(nameKey, { name: name.trim() }), // a blank field is not scolded before the first key
    // a template waits for the columns it prefills from; the empty flow reads none
    isHeld: (pick !== 'blank' && read.isReading) || problems.isAfterBad || problems.silent.length > 0 || (replacedId === undefined ? nameKey !== undefined : entering !== undefined),
  };
}
