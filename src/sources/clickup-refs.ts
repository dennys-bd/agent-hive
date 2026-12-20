import type { RefGrammar } from '../blocker-refs.js';

// CU-<id> is how the Hive shows a task with no custom id; a custom id has its Space's own prefix. Written out, with no import of a ClickUp
// call, so the UI's bundle of blocker-refs pulls in none
const REF = /^(?:CU-[A-Za-z0-9]+|[A-Z][A-Z0-9_]*-\d+)$/;
const TASK_URL = /^https:\/\/app\.clickup\.com\/t\/(?:[A-Za-z0-9]+|\d+\/[A-Z][A-Z0-9_]*-\d+)\/?$/;

/** ClickUp's entry of REF_GRAMMARS (#1247): every form names its task in the whole team, so no ref is short and every one passes namespaced
 * both ways. Which form a ref is, and the call that finds its task, are 4.3's. */
export const clickupRefs: RefGrammar = {
  refOf: (text) => {
    const trimmed = text.trim();
    return REF.test(trimmed) || TASK_URL.test(trimmed) ? trimmed : undefined;
  },
  isShort: () => false,
  forms: 'CU-86abc, ABC-12, a ClickUp task URL',
};
