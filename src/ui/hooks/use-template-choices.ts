import { useState } from 'react';
import { defaultOptions, type TemplateOptions, type TemplateSource } from '../../flow-templates';
import type { SettingsDraft } from '@/lib/settings-form';
import { editedSource, seedSources, withHiddenColumns } from '@/lib/settings-templates';
import type { CatalogPick } from '@/lib/template-choices';

type Switches = Omit<TemplateOptions, 'sources'>;
export interface TemplateChoices {
  optionsOf(pick: CatalogPick): TemplateOptions;
  setSwitches(patch: Partial<Switches>): void;
  setSource(pick: CatalogPick, rowId: string, source: TemplateSource): void;
}

/** The options of the template dialog (#368). The switches are one set for every template; a source's columns are prefilled from `draft` until the
 * user edits them, kept per template and per flow replaced (`flowId`, absent when the template is added), so going back to one finds them. */
export function useTemplateChoices(draft: SettingsDraft, columns: Readonly<Record<string, readonly string[]>>, flowId?: string, taken?: readonly string[]): TemplateChoices {
  const [switches, setAll] = useState<Switches>(() => { const { sources: _sources, ...rest } = defaultOptions(); return rest; });
  const [edits, setEdits] = useState<Record<string, Record<number, TemplateSource>>>({});
  // By position, not by id: the tour drafts the config again when it changes under it, which gives every flow and row a new id
  const placeOf = (pick: CatalogPick): string => `${pick}:${draft.flows.findIndex((f) => f.id === flowId)}`;
  const sourcesOf = (pick: CatalogPick): TemplateOptions['sources'] => {
    if (pick === 'blank') return {};
    const options = { ...switches, sources: {} };
    const seeded = seedSources(draft, pick, options, columns, flowId, taken);
    return Object.fromEntries(draft.sources.flatMap((row, i) => {
      const edit = edits[placeOf(pick)]?.[i];
      const source = edit === undefined ? seeded[row.id] : withHiddenColumns(draft, pick, options, row.id, edit, flowId);
      return source === undefined ? [] : [[row.id, source]];
    }));
  };
  return {
    optionsOf: (pick) => ({ ...switches, sources: sourcesOf(pick) }),
    setSwitches: (patch) => setAll((s) => ({ ...s, ...patch })),
    setSource: (pick, rowId, source) => {
      if (pick === 'blank') return;
      const kept = editedSource(pick, { ...switches, sources: {} }, sourcesOf(pick)[rowId] ?? source, source);
      const at = draft.sources.findIndex((row) => row.id === rowId);
      setEdits((all) => ({ ...all, [placeOf(pick)]: { ...all[placeOf(pick)], [at]: kept } }));
    },
  };
}
