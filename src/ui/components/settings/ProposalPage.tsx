import { useContext, useId } from 'react';
import { OpenSessionButton } from '@/components/settings/OpenSessionButton';
import { ProposalItem } from '@/components/settings/ProposalItem';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { ProposalReview } from '@/hooks/use-proposal-review';
import { t } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { sessionWho } from '@/lib/proposal-session';
import { sinceText } from '@/lib/proposals';
import type { ProposalSession, ProposalSummary, ShownItem, State } from '../../../types';

interface ProposalPageProps { workspace: string; proposal: NonNullable<ProposalSummary['proposal']>; review: ProposalReview; state?: State }

/** Whether `workspace`'s proposal page is on screen: it says by itself that another proposal came, so no toast does. */
export const isProposalShown = (workspace: string): boolean => [...document.querySelectorAll('[data-proposal]')].some((el) => el.getAttribute('data-proposal') === workspace);

function Replaced({ at, onShow }: { at: string; onShow(): void }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-md border bg-background p-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm">{t('proposal.replaced', { time: sinceText(at) })}</span>
        <span className="text-muted-foreground text-xs">{t('proposal.replaced.hint')}</span>
      </div>
      <Button type="button" size="sm" className="shrink-0" onClick={onShow}>{t('proposal.replaced.show')}</Button>
    </div>
  );
}

// Before the first read lands
function Unread({ hasFailed, onRetry }: { hasFailed: boolean; onRetry(): void }) {
  if (!hasFailed) return <span className="text-muted-foreground"><Spinner /></span>;
  return (
    <p role="alert" className="flex items-center gap-2 text-sm">
      {t('proposal.notRead')}<Button type="button" variant="outline" size="sm" onClick={onRetry}>{t('newWorkspace.retry')}</Button>
    </p>
  );
}

interface CardProps { title: string; hint?: string; items: readonly ShownItem[]; review: ProposalReview; session: ProposalSession; state?: State }

function Card({ title, hint, items, review, session, state }: CardProps) {
  const id = useId();
  const { problem } = review;
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card shadow-sm">
      <div className="flex items-baseline gap-2 border-b px-5 py-3">
        <h2 id={id} className="font-semibold text-sm">{title}</h2>
        {hint !== undefined && <span className="text-muted-foreground text-xs">{hint}</span>}
      </div>
      <ul className="divide-y">
        {items.map((item) => (
          <ProposalItem
            key={item.id} item={item} session={session} state={state} isTicked={review.ticked.has(item.id)} isLocked={review.isBusy || review.replacedAt !== undefined}
            refusal={problem?.kind === 'refused' && problem.item === item.id ? problem.reason : undefined} onToggle={() => review.toggle(item.id)}
          />
        ))}
      </ul>
    </section>
  );
}

/** Settings › workspaces › a workspace › proposal (#1410, #1411): the header and the ways back, then the changes, by whether they reach another
 *  workspace. Its bar is in the footer's place (ProposalBar). */
export function ProposalPage({ workspace, proposal, review, state }: ProposalPageProps) {
  const openSettings = useContext(OpenSettingsContext);
  const { shown } = review;
  const { session, at } = shown ?? proposal; // the shown one's: the summary may already be of the one that replaced it
  const card = { review, session, state };
  return (
    <div data-proposal={workspace} className="flex max-w-5xl flex-col gap-6">
      <header className="flex items-end gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <nav aria-label={t('settings.source.crumb')} className="flex items-center gap-1 text-muted-foreground text-xs">
            <button type="button" className="hover:underline" onClick={() => openSettings?.({ section: 'workspaces' })}>{t('settings.section.workspaces')}</button>
            <span aria-hidden>/</span>
            <button type="button" className="hover:underline" onClick={() => openSettings?.({ section: 'workspaces', workspace })}>{workspace}</button>
            <span aria-hidden>/</span>
            <span>{t('proposal.page')}</span>
          </nav>
          <h1 className="font-semibold text-lg leading-none">{t('proposal.page.title', { workspace })}</h1>
          {state && <p className="text-muted-foreground text-xs">{t('proposal.page.hint', { who: sessionWho(state, session), time: sinceText(at) })}</p>}
        </div>
        {state && <OpenSessionButton state={state} session={session} variant="outline" />}
      </header>
      {review.replacedAt !== undefined && <Replaced at={review.replacedAt} onShow={review.showNext} />}
      {shown === undefined
        ? <Unread hasFailed={review.hasFailedToRead} onRetry={review.retry} />
        : (
          <>
            <Card {...card} title={t('proposal.card.own', { workspace })} items={shown.items.filter((item) => item.affects.length === 0)} />
            <Card {...card} title={t('proposal.card.others')} hint={t('proposal.card.others.hint')} items={shown.items.filter((item) => item.affects.length > 0)} />
            <p className="text-muted-foreground text-xs">{t('proposal.closing')}</p>
          </>
        )}
    </div>
  );
}
