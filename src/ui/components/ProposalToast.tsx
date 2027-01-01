import { useEffect, useRef } from 'react';
import { NOTICE_MS, NOTICE_WIDTH, NoticeShell } from '@/components/NoticeShell';
import { isProposalShown } from '@/components/settings/ProposalPage';
import { Button } from '@/components/ui/button';
import { t, tPlural } from '@/i18n';
import { closeOffer, kindsText, onProposalEvent, refreshProposals, useProposalSummaries } from '@/lib/proposals';
import type { SettingsView } from '@/lib/settings-sections';
import { toast } from '@/lib/toast';
import type { ProposalSummary } from '../../types';

type Proposal = NonNullable<ProposalSummary['proposal']>;
type OpenSettings = (view: SettingsView) => void;

function tell(workspace: string, { left, kinds }: Proposal, openSettings: OpenSettings): void {
  toast.custom((id) => {
    const review = (): void => {
      toast.dismiss(id);
      openSettings({ section: 'workspaces', proposal: workspace });
    };
    return (
      <NoticeShell
        title={t('proposal.toast.title', { workspace })} body={t('proposal.toast.body', { items: tPlural('proposal.items', left, { n: left }), kinds: kindsText(kinds) })}
        actions={<Button type="button" variant="outline" size="sm" className="h-7" onClick={review}>{t('proposal.review')}</Button>} onClose={() => toast.dismiss(id)}
      />
    );
  }, { duration: NOTICE_MS, style: { width: NOTICE_WIDTH } });
}

// Nothing on screen waits for this read: the rows keep what they know, and the next event reads again
const read = (): void => { refreshProposals().catch((err: unknown) => console.error('proposals: not read', err)); };

/** Reads the workspaces' proposals for the whole page (#1410) and tells of each new one once. In App only, so a detached window neither reads nor tells. */
export function ProposalToastHost({ connected, openSettings }: { connected: boolean; openSettings: OpenSettings }) {
  const summaries = useProposalSummaries();
  const seen = useRef<ReadonlySet<string> | undefined>(undefined); // the proposals known since the page opened; undefined before the first read
  useEffect(() => { if (connected) read(); }, [connected]); // at the start, and when the stream is back: what it sent meanwhile is lost
  useEffect(() => onProposalEvent(read), []);
  useEffect(() => {
    if (summaries === undefined) return;
    const known = seen.current;
    seen.current = new Set([...(known ?? []), ...summaries.flatMap(({ proposal }) => proposal?.id ?? [])]);
    for (const { workspace, asked, proposal } of summaries) {
      if (asked !== undefined || proposal !== undefined) closeOffer(workspace); // or the offer would come back once the proposal closes
      if (known === undefined || proposal === undefined || known.has(proposal.id) || isProposalShown(workspace)) continue;
      tell(workspace, proposal, openSettings);
    }
  }, [summaries, openSettings]);
  return null;
}
