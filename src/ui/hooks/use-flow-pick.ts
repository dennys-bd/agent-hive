// The tour's flow step (#368): the picked template in the place of the one flow the boot wrote. Every save goes through one path, the settings
// draft, so the server checks it as a save of Settings.
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildFlow, FLOW_TEMPLATES, type TemplateId, type TemplateOptions } from '../../flow-templates';
import type { SettingsBody, SettingsInfo, SettingsResult } from '../../types';
import { sourceRows } from '@/hooks/use-flow-template';
import { useSourceColumns } from '@/hooks/use-source-columns';
import { useTemplateChoices } from '@/hooks/use-template-choices';
import { postJson } from '@/lib/api';
import { draftFrom, type SettingsDraft, toSettingsBody, validateSettings } from '@/lib/settings-form';
import { withTemplateReplaced } from '@/lib/settings-templates';
import { type TemplateProblems, templateProblems, withValidValues } from '@/lib/template-choices';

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

// The same values in the same order, under other keys
const rekeyed = (sources: TemplateOptions['sources'], from: readonly string[], to: readonly string[]): TemplateOptions['sources'] =>
  Object.fromEntries(from.flatMap((key, i) => (sources[key] === undefined ? [] : [[to[i], sources[key]]])));

// What each source answered, read once, under the row ids of the draft now: every save drafts the config again, with new ids
function useColumns(info: SettingsInfo, draft: SettingsDraft) {
  const [first] = useState(() => draftFrom(info));
  const read = useSourceColumns(first);
  const now = <T,>(byRow: Record<string, T>): Record<string, T> =>
    Object.fromEntries(draft.sources.flatMap((row, i) => { const value = byRow[first.sources[i]?.id]; return value === undefined ? [] : [[row.id, value]]; }));
  return { columns: now(read.columns), errors: now(read.errors), isReading: read.isReading };
}

// The last valid choices, what a skip falls back to: the delay is one for every template, the columns are each template's own, by position, since
// a save gives each row a new id
function useLastValid(draft: SettingsDraft, pick: TemplateId, options: TemplateOptions, problems: TemplateProblems): () => TemplateOptions {
  const rowIds = draft.sources.map((row) => row.id);
  const places = rowIds.map((_, i) => String(i));
  const valid = useRef<{ after: string; byPick: Partial<Record<TemplateId, TemplateOptions>> }>({ after: options.after, byPick: {} });
  useEffect(() => {
    const { after, byPick } = valid.current;
    valid.current = {
      after: problems.isAfterBad ? after : options.after,
      byPick: problems.silent.length > 0 ? byPick : { ...byPick, [pick]: { ...options, sources: rekeyed(options.sources, rowIds, places) } },
    };
  });
  return () => {
    const { after, byPick } = valid.current;
    const last = byPick[pick];
    return { ...(last === undefined ? options : { ...last, sources: rekeyed(last.sources, places, rowIds) }), after };
  };
}

/** `onSaved` reads the page's config again; a save that fails leaves its message in `error` and answers it. */
export function useFlowPick(info: SettingsInfo, onSaved: () => Promise<unknown>) {
  const draft = useMemo(() => draftFrom(info), [info]);
  const { columns, errors, isReading } = useColumns(info, draft);
  const choices = useTemplateChoices(draft, columns, draft.flows[0].id);
  const [pick, setPick] = useState<TemplateId>(() => templateNamed(info.config?.comb.flows[0]?.name));
  const [isSaving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const options = choices.optionsOf(pick);
  const problems = templateProblems(pick, options, []);
  const isValid = !problems.isAfterBad && problems.silent.length === 0;
  const lastValid = useLastValid(draft, pick, options, problems);

  // undefined once saved, or with nothing to save; else what refused it
  async function save(id: TemplateId, chosen: TemplateOptions): Promise<string | undefined> {
    const next = replaced(draft, info, id, chosen);
    const body = bodyOf(next);
    if (JSON.stringify(body.flows) === JSON.stringify(bodyOf(draft).flows)) return undefined;
    const problem = validateSettings(next);
    if (problem) return problem.message;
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
      if (await run(id, choices.optionsOf(id)) !== undefined) setPick(pick);
    },
    /** Saves the choices, an invalid one as it last was valid; answers what refused them. */
    apply: (): Promise<string | undefined> => run(pick, withValidValues(pick, options, lastValid(), [])),
  };
}
