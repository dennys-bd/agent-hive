import { useState } from 'react';
import type { Variable } from '../../template-variables';
import type { SettingsView } from '@/lib/settings-sections';
import type { Variables } from '@/hooks/use-variables';
import { type MessageKey, t } from '@/i18n';
import { sendJson, WriteCancelled } from '@/lib/api';
import { bodyOf, draftOf, type VariableDraft } from '@/lib/variable-form';
import { VARIABLES_CHANGED } from '@/lib/workspace-values';

export interface VariableRefused { isName: boolean; text: string }
export interface VariableForms {
  form?: { variable?: Variable; draft: VariableDraft; saved: VariableDraft }; // the open one
  kept?: VariableDraft; // a new variable left with changes
  refusal?: VariableRefused; isSaving: boolean;
  into?: string; // #1262: the template whose header a new variable enters once created
  isWriting: boolean; // some form has changes, open or not
  closed?: { name?: string }; // a new object for every form closed: the row the focus goes to
  isUnsaved(name: string): boolean;
  show(name: string): void; change(draft: VariableDraft): void; cancel(): void; save(): Promise<void>; remove(): Promise<void>;
}

const NEW = ''; // a new variable's key: no variable has an empty name
const NAME_REFUSALS: Partial<Record<string, MessageKey>> = { name: 'variables.form.badName', builtIn: 'variables.form.builtIn', taken: 'variables.form.taken' };
const REFUSALS: Partial<Record<string, MessageKey>> = { definition: 'variables.form.noOptions', noValue: 'variables.form.noValue', value: 'variables.form.badValue' };
const codeOf = (err: unknown): string => (err instanceof Error && 'code' in err ? String(err.code) : '');

function refusalOf(err: unknown, name: string, failed: MessageKey): VariableRefused | undefined {
  if (err instanceof WriteCancelled) return undefined; // the user's own cancel (#469)
  const code = codeOf(err);
  const ofName = NAME_REFUSALS[code];
  if (ofName !== undefined) return { isName: true, text: t(ofName, { name }) };
  const key = REFUSALS[code];
  if (key === undefined) console.error(`settings: the variable ${name} was not written`, err);
  return { isName: false, text: t(key ?? failed, { name }) };
}

const isSame = (a: VariableDraft, b: VariableDraft): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The variables section's forms (#1262), held by Settings: one open at a time, and the changes of every form left open kept until they are
 * saved or cancelled. A form keeps its draft only while it differs from what is saved. */
export function useVariableForms({ read, reload }: Variables, opening?: string, from?: SettingsView['from']): VariableForms {
  const [origin, setOrigin] = useState(from?.list === undefined ? undefined : from); // until the new variable is created or cancelled
  const [open, setOpen] = useState(opening);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, VariableDraft>>(new Map());
  const [refusal, setRefusal] = useState<VariableRefused>();
  const [isSaving, setSaving] = useState(false);
  const [closed, setClosed] = useState<{ name?: string }>();
  const variable = open === undefined ? undefined : read?.definitions.find((each) => each.name === open);
  const key = variable?.name ?? NEW;
  const saved = open === undefined || read === undefined ? undefined : draftOf(variable, read, open);
  const form = saved === undefined ? undefined : { variable, saved, draft: drafts.get(key) ?? saved };

  const keep = (draft: VariableDraft | undefined): void => setDrafts((last) => new Map([...last].filter(([each]) => each !== key).concat(draft === undefined ? [] : [[key, draft]])));
  const show = (name: string | undefined): void => { setOpen(name); setRefusal(undefined); };
  const write = async (name: string, failed: MessageKey, send: () => Promise<unknown>, next: string | undefined): Promise<boolean> => {
    setSaving(true);
    setRefusal(undefined);
    try {
      await send();
    } catch (err) {
      setRefusal(refusalOf(err, name, failed));
      return false;
    } finally {
      setSaving(false);
    }
    window.dispatchEvent(new Event(VARIABLES_CHANGED));
    keep(undefined);
    show(undefined); // before the read: a variable just removed would open as a new one
    await reload();
    setClosed({ name: next });
    return true;
  };
  const pathOf = (name: string): string => `/api/variables/${encodeURIComponent(name)}`;
  return {
    form, refusal, isSaving, closed, into: origin?.template, isWriting: drafts.size > 0, kept: form !== undefined && key === NEW ? undefined : drafts.get(NEW),
    isUnsaved: (name) => drafts.has(name), show,
    change: (draft) => { setRefusal(undefined); keep(saved !== undefined && isSame(draft, saved) ? undefined : draft); },
    cancel: () => {
      keep(undefined);
      show(undefined);
      setClosed({ name: variable?.name });
      if (variable === undefined) setOrigin(undefined);
    },
    save: async () => {
      if (form === undefined || read === undefined) return;
      const name = form.draft.name.trim();
      if (name === '') { setRefusal({ isName: true, text: t('variables.form.badName') }); return; } // no route has an empty name
      const isWritten = await write(name, 'variables.form.notSaved', () => sendJson('PUT', pathOf(name), bodyOf(form.draft, variable, read)), name);
      if (!isWritten || variable !== undefined) return;
      origin?.list?.(name);
      setOrigin(undefined);
    },
    remove: async () => {
      if (variable === undefined || read === undefined) return;
      const next = read.definitions[read.definitions.indexOf(variable) + 1]?.name;
      await write(variable.name, 'variables.form.notRemoved', () => sendJson('DELETE', pathOf(variable.name)), next);
    },
  };
}
