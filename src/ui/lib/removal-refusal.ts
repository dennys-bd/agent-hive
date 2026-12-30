// Why git refused a removal, in the user's language (#660). In lib since #1392: the delete dialogs and refusal-toast.ts share it.
import { t } from '../i18n.js';

/** Why a removal without force was refused (#660): the routes' codes, the UI's own copy of src/worktree-base.ts's union. #1053: noAccount, the
 * GitLab hosts whose merged MR could not be read. */
export type Refusal = { reason: 'dirty'; path: string; files: string } | { reason: 'unmerged'; branch: string; target: string; noAccount?: string[] } | { reason: 'unexpected' };

/** What a caller that posts by itself keeps for a post that failed (#660): the server's words are never shown. */
export const UNEXPECTED_REFUSAL: Refusal = { reason: 'unexpected' };

// #1053: the unmerged line, then one per GitLab host the removal had no account for
const unmergedText = ({ branch, target, noAccount = [] }: Extract<Refusal, { reason: 'unmerged' }>): string =>
  [t('deleteActivity.refused.unmerged', { branch, target }), ...noAccount.map((host) => t('deleteActivity.refused.noAccount', { host }))].join('\n');

/** A refusal's copy in the user's language (#660); git's own words are in hive.log. */
export function refusalText(refused: Refusal): string {
  switch (refused.reason) {
    case 'dirty': return t('deleteActivity.refused.dirty', { path: refused.path, files: refused.files });
    case 'unmerged': return unmergedText(refused);
    case 'unexpected': return t('deleteActivity.refused.unexpected');
  }
}

const REASONS: readonly unknown[] = ['dirty', 'unmerged', 'unexpected'] satisfies Refusal['reason'][];

/** The refusal a failed delete's answer carries (#1392); undefined for any other answer. */
export function refusedIn(body: unknown): Refusal | undefined {
  const refused = (body as { refused?: { reason?: unknown } } | null | undefined)?.refused;
  return REASONS.includes(refused?.reason) ? (refused as Refusal) : undefined;
}
