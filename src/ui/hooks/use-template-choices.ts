import { useState } from 'react';
import { defaultOptions, type TemplateOptions, type TemplateSource } from '../../flow-templates';
import type { SettingsDraft } from '@/lib/settings-form';
import { seedSources } from '@/lib/settings-templates';
import type { CatalogPick } from '@/lib/template-choices';

type Switches = Omit<TemplateOptions, 'sources'>;
export interface TemplateChoices {
  optionsOf(pick: CatalogPick): TemplateOptions;
  setSwitches(patch: Partial<Switches>): void;
  setSource(pick: CatalogPick, rowId: string, source: TemplateSource): void;
}

/** The options of the template dialog (#368). The switches are one set for every template; a source's columns are prefilled from `draft` until the
 * user edits them, kept per template and per flow replaced (`flowId`, absent when the template is added), so going back to one finds them. */
export function useTemplateChoices(draft: SettingsDraft, columns: Readonly<Record<string, readonly string[]>>, flowId?: string): TemplateChoices {
  const [switches, setAll] = useState<Switches>(() => { const { sources: _sources, ...rest } = defaultOptions(); return rest; });
  const [edits, setEdits] = useState<Record<string, Record<number, TemplateSource>>>({});
  // By position, not by id: the tour drafts the config again after each save, which gives every flow and row a new id
  const placeOf = (pick: CatalogPick): string => `${pick}:${draft.flows.findIndex((f) => f.id === flowId)}`;
  const sourcesOf = (pick: CatalogPick): TemplateOptions['sources'] => {
    const seeded = pick === 'blank' ? {} : seedSources(draft, pick, { ...switches, sources: {} }, columns, flowId);
    return Object.fromEntries(draft.sources.flatMap((row, i) => {
      const source = edits[placeOf(pick)]?.[i] ?? seeded[row.id];
      return source === undefined ? [] : [[row.id, source]];
    }));
  };
  return {
    optionsOf: (pick) => ({ ...switches, sources: sourcesOf(pick) }),
    setSwitches: (patch) => setAll((s) => ({ ...s, ...patch })),
    setSource: (pick, rowId, source) => {
      const at = draft.sources.findIndex((row) => row.id === rowId);
      setEdits((all) => ({ ...all, [placeOf(pick)]: { ...all[placeOf(pick)], [at]: source } }));
    },
  };
}
