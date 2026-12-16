import { isRepositoryPath } from '../../run-commands.js';
import { WAIT_CONDITIONS, type WaitCondition } from '../../types.js';
import { t } from '../i18n.js';

// Settings › fluxo's wait stage (#1187): its own rules, pure, so node:test checks them; the components only render them.

/** The conditions once one is switched, always in WAIT_CONDITIONS order: the parser refuses any other. */
export const withCondition = (conditions: readonly WaitCondition[], condition: WaitCondition, isOn: boolean): WaitCondition[] =>
  WAIT_CONDITIONS.filter((c) => (c === condition ? isOn : conditions.includes(c)));

/** What a wait's typed list holds: check names, matched with case, or repositories, matched without it. */
export type EntryKind = 'check' | 'repository';
/** What a typed list does with its text: the new list, the refused text still typed ('' = none) and the first refusal's message. */
export interface SplitEntries { list: string[]; refused: string; message?: string }

const keyOf = (name: string, kind: EntryKind): string => (kind === 'repository' ? name.toLowerCase() : name);

function refusalOf(name: string, list: readonly string[], kind: EntryKind): string | undefined {
  if (kind === 'repository' && !isRepositoryPath(name)) return t('settings.stages.entries.invalid', { name });
  return list.some((entry) => keyOf(entry, kind) === keyOf(name, kind)) ? t('settings.stages.entries.repeated', { name }) : undefined;
}

/** A typed or pasted text into its list: split on commas, trimmed, blanks dropped. What is refused stays typed, to be corrected. */
export function splitEntries(typed: string, list: readonly string[], kind: EntryKind): SplitEntries {
  const next = [...list];
  const refused: string[] = [];
  let message: string | undefined;
  for (const name of typed.split(',').map((part) => part.trim()).filter((part) => part !== '')) {
    const why = refusalOf(name, next, kind);
    if (why === undefined) next.push(name);
    else refused.push(name);
    message ??= why;
  }
  return { list: next, refused: refused.join(', '), ...(message === undefined ? {} : { message }) };
}
