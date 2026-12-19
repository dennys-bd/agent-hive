// The tour's flow step (#368): the picked template in the place of the one flow the boot wrote. Every save goes through one path, the settings
// draft, so the server checks it as a save of Settings.
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { buildFlow, FLOW_TEMPLATES, type TemplateId, type TemplateOptions } from '../../flow-templates';
import type { SettingsBody, SettingsInfo, SettingsResult } from '../../types';
import { sourceRows } from '@/hooks/use-flow-template';
import { useSourceColumns } from '@/hooks/use-source-columns';
import { type ChoicesSet, useTemplateChoices } from '@/hooks/use-template-choices';
import { postJson } from '@/lib/api';
import { draftFrom, type SettingsDraft, toSettingsBody, validateSettings } from '@/lib/settings-form';
import { withTemplateReplaced } from '@/lib/settings-templates';
import { isDelay, type TemplateProblems, templateProblems, withValidValues } from '@/lib/template-choices';

const templateNamed = (name: string | undefined): TemplateId => FLOW_TEMPLATES.find((template) => template.id === name && template.build)?.id ?? 'delivery';

// The keys a pick writes. No stageMoves: every template has Dev and In Review, so the save always finds a stage for a task
const bodyOf = (draft: SettingsDraft): Pick<SettingsBody, 'prefix' | 'flows' | 'sources'> => {
  const { prefix, flows, sources } = toSettingsBody(draft);
  return { prefix, flows, sources };
};

const replaced = (draft: SettingsDraft, info: SettingsInfo, pick: TemplateId, options: TemplateOptions): SettingsDraft => {
  const [flow] = draft.flows;
  const built = buildFlow(pick, { ...options, after: options.after.trim() }, { name: pick, taken: [], agent: draft.defaultAgent });
  return { ...draft, ...withTemplateReplaced(draft, flow.id, built, {}, info.config?.comb.flows[0]), flows: [{ ...flow, name: pick }] };
};

interface LastValid { after: string; byPick: Partial<Record<TemplateId, TemplateOptions>> }
interface FlowBase { info: SettingsInfo; draft: SettingsDraft; ours: readonly string[] } // ours: the bodies of the base and of this step's saves since
/** The step's state, which the page holds: the tour goes away under Settings. */
export interface FlowPickState { base: FlowBase; set: ChoicesSet; valid: LastValid }

const writtenBy = (draft: SettingsDraft): string => { const { flows, sources } = bodyOf(draft); return JSON.stringify({ flows, sources }); };

// What each pick starts from: the flow and the sources as the step found them, not as the last pick's save left them, or trying a template and coming
// back would leave the columns, switchAt and the entries where that one put them. A change of those made elsewhere starts over from it; the rest of
// the config, the default agent for one, is always the saved one
function useBase(info: SettingsInfo, now: SettingsDraft, start: FlowBase | undefined) {
  const [base, setBase] = useState<FlowBase>(() => start ?? { info, draft: now, ours: [writtenBy(now)] });
  if (!base.ours.includes(writtenBy(now))) setBase({ info, draft: now, ours: [writtenBy(now)] });
  const { flows, stages, transitions, sources } = base.draft;
  return { base, draft: { ...now, flows, stages, transitions, sources }, claim: (saved: SettingsDraft): void => setBase((b) => ({ ...b, ours: [...b.ours, writtenBy(saved)] })) };
}

// What each source answered, read once, under the row ids of the draft now
function useColumns(draft: SettingsDraft) {
  const [first] = useState(draft);
  const read = useSourceColumns(first);
  const now = <T,>(byRow: Record<string, T>): Record<string, T> =>
    Object.fromEntries(draft.sources.flatMap((row, i) => { const value = byRow[first.sources[i]?.id]; return value === undefined ? [] : [[row.id, value]]; }));
  return { columns: now(read.columns), errors: now(read.errors), isReading: read.isReading };
}

// The last valid choices, what leaving the dialog or picking on the card falls back to: the delay is one for every template, judged even while Done
// hides it; the columns are each template's own, in the rows' order, since a new base gives the rows new ids
function useLastValid(draft: SettingsDraft, pick: TemplateId, options: TemplateOptions, problems: TemplateProblems, start: LastValid | undefined): { valid: RefObject<LastValid>; lastValid(id: TemplateId, chosen: TemplateOptions): TemplateOptions } {
  const valid = useRef<LastValid>(start ?? { after: options.after, byPick: {} });
  useEffect(() => {
    const { after, byPick } = valid.current;
    valid.current = { after: isDelay(options.after) ? options.after : after, byPick: problems.silent.length > 0 ? byPick : { ...byPick, [pick]: options } };
  });
  return { valid, lastValid: (id, chosen) => {
    const { after, byPick } = valid.current;
    const last = byPick[id] ?? chosen;
    const inOrder = Object.values(last.sources);
    const sources = Object.fromEntries(draft.sources.map((row, i) => [row.id, inOrder[i] ?? chosen.sources[row.id]]));
    return withValidValues(id, chosen, { ...last, sources, after }, []);
  } };
}

/** `onSaved` reads the page's config again; a save that fails leaves its message in `error` and answers it. */
export function useFlowPick(info: SettingsInfo, onSaved: () => Promise<unknown>, kept?: RefObject<FlowPickState | undefined>) {
  const now = useMemo(() => draftFrom(info), [info]);
  const [start] = useState(() => (kept?.current?.base.ours.includes(writtenBy(now)) ? kept.current : undefined)); // none after a change made in Settings
  const { base, draft, claim } = useBase(info, now, start?.base);
  const { columns, errors, isReading } = useColumns(draft);
  const choices = useTemplateChoices(draft, columns, draft.flows[0].id, undefined, start?.set);
  const [pick, setPick] = useState<TemplateId>(() => templateNamed(info.config?.comb.flows[0]?.name));
  const [isSaving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const options = choices.optionsOf(pick);
  const problems = templateProblems(pick, options, []);
  const isValid = !problems.isAfterBad && problems.silent.length === 0;
  const { valid, lastValid } = useLastValid(draft, pick, options, problems, start?.valid);
  useEffect(() => { if (kept) kept.current = { base, set: choices.set, valid: valid.current }; });

  // undefined once saved, or with nothing to save; else what refused it
  async function save(id: TemplateId, chosen: TemplateOptions): Promise<string | undefined> {
    const next = replaced(draft, base.info, id, chosen);
    const body = bodyOf(next);
    if (JSON.stringify(body.flows) === JSON.stringify(bodyOf(now).flows)) return undefined;
    const problem = validateSettings(next);
    if (problem) return problem.message;
    claim(next);
    try { await postJson<SettingsResult>('/settings', body); await onSaved(); return undefined; }
    catch (err) { return (err as Error).message; }
  }
  async function run(id: TemplateId, chosen: TemplateOptions): Promise<string | undefined> {
    setSaving(true);
    setError(undefined);
    const refusal = await save(id, chosen);
    setSaving(false);
    setError(refusal);
    return refusal;
  }
  return {
    pick, setPick, options, problems, isValid, choices, error, rows: sourceRows(draft, columns, errors),
    isBusy: isSaving || isReading, // one save at a time, and none before the columns a pick prefills are read
    choose: async (id: TemplateId): Promise<void> => {
      setPick(id);
      if (await run(id, lastValid(id, choices.optionsOf(id))) !== undefined) setPick(pick);
    },
    /** Saves the choices, an invalid one as it last was valid; answers what refused them. */
    apply: (): Promise<string | undefined> => run(pick, lastValid(pick, options)),
  };
}
