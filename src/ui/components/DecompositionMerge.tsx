import type { MergeMethod } from '../../types';
import { t, tPlural } from '@/i18n';
import { prNumber } from '../../pull-requests';
import { useApprovalMethods } from '@/hooks/use-approval-methods';
import { type DialogMerge, mergePlace } from '@/lib/decomposition-merge';
import { rememberedMethods } from '@/lib/merge-method';
import { refusalWords } from '@/lib/merge-words';

// The create dialog's merge (#1240, create-issues.hv.html): the row before the press, and the lines while it merges and after a refusal.

const MUTED = 'text-muted-foreground';
const METHOD = { merge: 'pr.method.merge', squash: 'pr.method.squash', rebase: 'pr.method.rebase' } as const;
const how = (method: MergeMethod | undefined) => method !== undefined && <span className={MUTED}> ({t(METHOD[method])})</span>;

/** What the press merges, in order, each with its method once known. */
export function MergeRow({ activityId, opens, urls }: { activityId: string; opens?: string; urls: string[] }) {
  const methods = useApprovalMethods(activityId, urls);
  const items = [
    ...(opens === undefined ? [] : [{ key: 'opens', label: t('approval.merge.decompositionPr'), method: rememberedMethods([opens])[opens] }]),
    ...urls.map((url) => ({ key: url, label: `#${prNumber(url)}`, method: methods[url] as MergeMethod | undefined })),
  ];
  if (items.length === 0) return null;
  return (
    <p className="text-sm">
      <span className={MUTED}>{`${t('decomposition.mergeRow')} `}</span>
      {items.map((item, at) => <span key={item.key}>{at > 0 && t('decomposition.mergeThen')}{item.label}{how(item.method)}</span>)}
    </p>
  );
}

/** How many were created, and in whose words; absent when the dialog never read the preview. */
export interface Created { n: number; isHive: boolean }

/** The line while the approval merges: what was created, then the PR it is on. Read out by the dialog's status region. */
export function mergingLine({ merge }: DialogMerge, created: Created | undefined): string {
  const place = mergePlace(merge);
  const line = place === undefined ? t('approval.merge.merging') : t(place.isChecks ? 'decomposition.checksNote' : 'decomposition.mergingNote', { pr: place.pr, k: place.k, m: place.m });
  return [...(created === undefined ? [] : [tPlural(created.isHive ? 'decomposition.createdTasks' : 'decomposition.createdIssues', created.n, { n: created.n })]), line].join(' ');
}

/** The line once everything is created and only the approval is left (#1352), with no count when the preview could not be read. */
export function createdLine(created: Created | undefined, hasPrs: boolean): string {
  if (created === undefined) return t(hasPrs ? 'decomposition.createdLeftAll' : 'decomposition.createdAll');
  const [left, alone] = created.isHive ? ['decomposition.createdLeftTasks', 'decomposition.createdTasks'] as const : ['decomposition.createdLeft', 'decomposition.createdIssues'] as const;
  return tPlural(hasPrs ? left : alone, created.n, { n: created.n });
}

/** Why the merge stopped, after what was created and stays; undefined while nothing was refused. */
export function refusedLine({ merge }: DialogMerge, created: Created | undefined): string | undefined {
  const words = refusalWords(merge);
  if (words === undefined) return undefined;
  const kept = created === undefined ? [] : [tPlural(created.isHive ? 'decomposition.keptTasks' : 'decomposition.keptIssues', created.n, { n: created.n })];
  return [...kept, t('decomposition.refused', { pr: words.pr, reason: words.reason, recovery: words.recovery })].join(' ');
}
