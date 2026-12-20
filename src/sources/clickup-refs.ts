import type { RefGrammar } from '../blocker-refs.js';

// CU-<id> is how the Hive shows a task with no custom id; a custom id has its Space's own prefix. Written out, with no import of a ClickUp
// call, so the UI's bundle of blocker-refs pulls in none
const INTERNAL = /^CU-([A-Za-z0-9]+)$/;
const CUSTOM = /^[A-Z][A-Z0-9_]*-\d+$/;
const TASK_URL = /^https:\/\/app\.clickup\.com\/t\/(?:([A-Za-z0-9]+)|(\d+)\/([A-Z][A-Z0-9_]*-\d+))\/?$/;

/** The task a ref names (#1255): by internal id, by custom id, or by either when it fits both, as CU-12 does in a Space whose prefix is CU.
 * team: the ClickUp workspace a URL says the custom id is of. */
export interface ClickupRefName { customId?: string; id?: string; team?: string }

export function clickupRefName(text: string): ClickupRefName | undefined {
  const trimmed = text.trim();
  const url = TASK_URL.exec(trimmed);
  if (url !== null) return url[1] === undefined ? { customId: url[3], team: url[2] } : { id: url[1] };
  const id = INTERNAL.exec(trimmed)?.[1];
  const isCustom = CUSTOM.test(trimmed);
  return id === undefined && !isCustom ? undefined : { ...(isCustom ? { customId: trimmed } : {}), ...(id === undefined ? {} : { id }) };
}

/** ClickUp's entry of REF_GRAMMARS (#1247): every form names its task in the whole team, so no ref is short and every one passes namespaced
 * both ways. */
export const clickupRefs: RefGrammar = {
  refOf: (text) => (clickupRefName(text) === undefined ? undefined : text.trim()),
  isShort: () => false,
  forms: 'CU-86abc, ABC-12, a ClickUp task URL',
};
