import { useContext } from 'react';
import { OpenSessionButton } from '@/components/settings/OpenSessionButton';
import { t } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { sessionWho } from '@/lib/proposal-session';
import { sinceText } from '@/lib/proposals';
import type { ProposalSummary, State } from '../../../types';

interface ProposalPageProps { workspace: string; proposal: NonNullable<ProposalSummary['proposal']>; state?: State }

/** Whether `workspace`'s proposal page is on screen: it says by itself that another proposal came, so no toast does. */
export const isProposalShown = (workspace: string): boolean => [...document.querySelectorAll('[data-proposal]')].some((el) => el.getAttribute('data-proposal') === workspace);

/** Settings › workspaces › a workspace › proposal (#1410): the header and the ways back. Its items and its bar are #1411's. */
export function ProposalPage({ workspace, proposal, state }: ProposalPageProps) {
  const openSettings = useContext(OpenSettingsContext);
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
          {state && <p className="text-muted-foreground text-xs">{t('proposal.page.hint', { who: sessionWho(state, proposal.session), time: sinceText(proposal.at) })}</p>}
        </div>
        {state && <OpenSessionButton state={state} session={proposal.session} variant="outline" />}
      </header>
    </div>
  );
}
