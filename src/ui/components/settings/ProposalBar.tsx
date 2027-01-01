import { CircleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import { Confirm } from '@/components/Confirm';
import { checkboxId } from '@/components/settings/ProposalItem';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { ProposalReview } from '@/hooks/use-proposal-review';
import { t, tPlural } from '@/i18n';
import { WriteCancelled } from '@/lib/api';
import { itemName } from '@/lib/proposal-review';
import { visibleText } from '@/lib/visible-text';

interface ProposalBarProps { review: ProposalReview; isUnsaved(name: string): boolean /* a variable's text in Settings › variables */ }

function goTo(item: string): void {
  const box = document.getElementById(checkboxId(item));
  box?.scrollIntoView({ block: 'center' });
  box?.focus({ preventScroll: true });
}

function Problem({ review: { problem, shown } }: { review: ProposalReview }) {
  if (problem === undefined) return null;
  const [before, after] = t('proposal.bar.refused').split('{item}');
  return (
    <p role="alert" className="flex min-w-0 items-start gap-1.5 text-xs">
      <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-destructive" />
      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {problem.kind === 'message'
          ? problem.text
          : <>{before}<button type="button" className="underline underline-offset-2" onClick={() => goTo(problem.item)}>{itemName(shown, problem.item)}</button>{after}</>}
      </span>
    </p>
  );
}

function Count({ review: { shown, ticked }, unsaved }: { review: ProposalReview; unsaved?: string }) {
  if (shown === undefined) return null;
  const left = shown.items.filter((item) => !item.applied).length;
  const applied = shown.items.length - left;
  const count = tPlural('proposal.bar.count', left, { n: ticked.size, left });
  return (
    <p role="status" className="text-muted-foreground text-xs">
      {unsaved === undefined ? [...(applied === 0 ? [] : [tPlural('proposal.applied', applied, { n: applied })]), count].join(' · ') : t('proposal.bar.variable', { name: visibleText(unsaved) })}
    </p>
  );
}

function Discard({ review, isLocked }: { review: ProposalReview; isLocked: boolean }) {
  const [error, setError] = useState<string>();
  const left = (review.shown?.items ?? []).filter((item) => !item.applied).length;
  const discard = async (): Promise<void> => {
    setError(undefined);
    try { await review.discard(); } catch (err) {
      if (!(err instanceof WriteCancelled)) {
        console.error('proposals: not discarded', err);
        setError(t('proposal.discard.failed'));
      }
      throw err; // the dialog stays
    }
  };
  return (
    <Confirm
      title={t('proposal.discard.title')} message={tPlural('proposal.discard.message', left, { n: left })} confirmLabel={t('proposal.discard')} onConfirm={discard} error={error}
      onOpenChange={() => setError(undefined)} trigger={<Button type="button" variant="outline" disabled={isLocked}>{t('proposal.discard')}</Button>}
    />
  );
}

/** The proposal page's bar (#1411), in the place and the look of the form's save bar. */
export function ProposalBar({ review, isUnsaved }: ProposalBarProps) {
  const { shown, ticked, isBusy } = review;
  const isLocked = isBusy || review.replacedAt !== undefined || shown === undefined;
  // A variable is saved whole: its unsaved text, saved later, would undo the item
  const unsaved = (shown?.items ?? []).flatMap((item) => (item.kind === 'variable' && ticked.has(item.id) && isUnsaved(item.name) ? [item.name] : [])).at(0);
  const label = ticked.size === 0 ? t('proposal.bar.apply') : tPlural('proposal.bar.applyItems', ticked.size, { n: ticked.size });
  return (
    <footer className="flex min-h-16 shrink-0 items-center gap-2 border-t bg-card px-12 py-3">
      {review.problem === undefined ? <Count review={review} unsaved={unsaved} /> : <Problem review={review} />}
      <div className="flex-1" />
      <Discard review={review} isLocked={isLocked} />
      <Button type="button" disabled={isLocked || ticked.size === 0 || unsaved !== undefined} onClick={review.apply}>{isBusy ? <><Spinner />{t('proposal.bar.applying')}</> : label}</Button>
    </footer>
  );
}
