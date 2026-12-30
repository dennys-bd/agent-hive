import { t } from '@/i18n';
import type { DeleteActivityScope } from '../../types';

const SCOPE_PARTS = ['session', 'transcripts'] as const;

/** What deleting an activity takes, one bullet each (#236, #573): the worktree, its branch and its terminals always, then what the scope adds. */
export function deletionParts(scope: DeleteActivityScope): string[] {
  const parts = ['worktree', 'branch', 'terminals', ...SCOPE_PARTS.filter((part) => scope[part])] as const;
  return parts.map((part) => `• ${t(`confirm.deleteActivity.${part}`)}`);
}
