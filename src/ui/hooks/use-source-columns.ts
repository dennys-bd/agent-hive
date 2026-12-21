import { useEffect, useState } from 'react';
import { getJson } from '@/lib/api';
import { columnNames } from '@/lib/settings-clickup';
import { type SettingsDraft, sourceColumnsUrl } from '@/lib/settings-form';

/** Each source row's board columns and, for a row whose read failed, the server's message. */
export interface SourceColumns { columns: Record<string, string[]>; errors: Record<string, string>; isReading: boolean }

/** The columns the flow template dialog offers (#368), read once per source when it mounts; `known` are the ones the page already has. A failed
 * read keeps the rest: the dialog falls back on the columns the draft cites. */
export function useSourceColumns(draft: SettingsDraft, known: Readonly<Record<string, string[]>> = {}): SourceColumns {
  const [read, setRead] = useState<SourceColumns>(() => ({ columns: {}, errors: {}, isReading: draft.sources.some((row) => known[row.id] === undefined) }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per mount: the dialog's sources do not change while it is open
  useEffect(() => {
    let isCurrent = true;
    const ask = async (id: string, url: string): Promise<void> => {
      try {
        const listed = columnNames(await getJson<unknown>(url)); // #1249: a ClickUp scope answers typed statuses; the template dialog matches names
        if (isCurrent) setRead((r) => ({ ...r, columns: { ...r.columns, [id]: listed } }));
      } catch (err) {
        if (isCurrent) setRead((r) => ({ ...r, errors: { ...r.errors, [id]: (err as Error).message } }));
      }
    };
    const asked = draft.sources.filter((row) => known[row.id] === undefined).map((row) => { const url = sourceColumnsUrl(draft, row); return url ? ask(row.id, url) : undefined; });
    void Promise.all(asked).then(() => { if (isCurrent) setRead((r) => ({ ...r, isReading: false })); });
    return () => { isCurrent = false; };
  }, []);
  return { ...read, columns: { ...read.columns, ...known } };
}
