// What an approval's merge says (#1240), worded once for the status box, the create dialog, the card and the toast.
import { currentMerge } from '../../on-approve.js';
import { prNumber, prRepo } from '../../pull-requests.js';
import { prHostName } from '../../repo-host.js';
import type { ApprovalMerge, ApprovalMergePr } from '../../types.js';
import { t, tPlural } from '../i18n.js';
import { listOf } from './settings-languages.js';

const refs = (prs: readonly ApprovalMergePr[]): string => listOf(prs.map((pr) => `#${prNumber(pr.url)}`), t('settings.formatters.and'));

/** Where a run stands, in the status word's and the card's words; none without one. */
export function mergeWord(merge: ApprovalMerge | undefined): string | undefined {
  if (merge === undefined) return undefined;
  if (merge.state === 'refused') return t('approval.merge.word.refused');
  return currentMerge(merge)?.pr.state === 'checks' ? t('approval.merge.checks') : t('approval.merge.merging');
}

/** The list's heading over a run: which PR of how many, or that it stopped. */
export function mergeHeading(merge: ApprovalMerge): string {
  if (merge.state === 'refused') return t('approval.merge.stopped');
  const { pr, n, m } = currentMerge(merge) ?? { pr: undefined, n: merge.prs.length, m: merge.prs.length };
  return pr?.state === 'checks' ? t('approval.merge.checksOf', { pr: prNumber(pr.url), k: n, m }) : t('approval.merge.mergingOf', { n, m });
}

/** Why a merge was refused, what already merged and what to do about it: the pieces each place puts together. */
export interface RefusalWords { pr: string; reason: string; merged?: string; recovery: string }

function reasonOf({ url, refusal, base }: ApprovalMergePr): string {
  if (refusal === 'conflict') return t('approval.refusal.conflict', { base: base ?? 'base' });
  if (refusal === 'permission') return t('approval.refusal.permission', { repo: prRepo(url) });
  return refusal === 'checks' || refusal === 'headMoved' || refusal === 'staleBase' ? t(`approval.refusal.${refusal}`) : t('approval.refusal.other', { host: prHostName(url) });
}

/** The refused run's words; undefined while nothing was refused. */
export function refusalWords(merge: ApprovalMerge | undefined): RefusalWords | undefined {
  const pr = merge?.state === 'refused' ? merge.prs.find((p) => p.state === 'refused') : undefined;
  if (merge === undefined || pr === undefined) return undefined;
  const merged = merge.prs.filter((p) => p.state === 'merged');
  const left = merge.prs.filter((p) => p.state !== 'merged');
  return {
    pr: prNumber(pr.url), reason: reasonOf(pr),
    ...(merged.length === 0 ? {} : { merged: tPlural('approval.merge.already', merged.length, { list: refs(merged) }) }),
    recovery: pr.refusal === 'conflict' ? tPlural('approval.recover.conflict', left.length, { list: refs(left) }) : t(`approval.recover.${pr.refusal ?? 'other'}`),
  };
}
