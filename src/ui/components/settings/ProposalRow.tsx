import { CircleAlertIcon } from 'lucide-react';
import { type ReactNode, useContext, useState } from 'react';
import { OpenSessionButton } from '@/components/settings/OpenSessionButton';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { t, tPlural } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { askedSession, rowState, sessionWho } from '@/lib/proposal-session';
import { askProblem, askProposal, closeOffer, refreshProposals, sinceText, useIsOffered, useProposalSummaries } from '@/lib/proposals';
import { shownSize } from '@/lib/xterm-setup';
import type { ProposalAsked, ProposalSummary, State } from '../../../types';

interface Ask { isAsking: boolean; problem?: string; send(): void }

// The ask and what went wrong with it, which stays on the row until the next one
function useAsk(workspace: string): Ask {
  const [isAsking, setIsAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  async function send(): Promise<void> {
    setIsAsking(true);
    setProblem(undefined);
    try {
      const { ptyId } = await askProposal(workspace, shownSize());
      if (ptyId === undefined) {
        setProblem(t('proposal.notOpened'));
        return;
      }
      // Read before the button is back, and not only on the event: a second click in between would open a second session
      await refreshProposals().catch((err: unknown) => console.error('proposals: not read', err));
      closeOffer(workspace);
    } catch (err) {
      setProblem(askProblem(err));
    } finally {
      setIsAsking(false);
    }
  }
  return { isAsking, problem, send: () => void send() };
}

const AskButton = ({ ask, variant }: { ask: Ask; variant: 'default' | 'outline' }) =>
  <Button type="button" variant={variant} size="sm" className="shrink-0" disabled={ask.isAsking} onClick={ask.send}>{t('proposal.ask')}</Button>;

interface LineProps { title: string; hint: string; mark?: ReactNode; isBoxed?: boolean; isQuiet?: boolean; children: ReactNode }

// isBoxed: what the user is asked to act on, an offer or a proposal
function Line({ title, hint, mark, isBoxed = false, isQuiet = false, children }: LineProps) {
  return (
    <div role={isQuiet ? undefined : 'status'} className={`flex items-center gap-3 text-sm ${isBoxed ? 'rounded-md border bg-background p-3' : 'min-h-8'}`}>
      {mark}
      <div className="flex min-w-0 flex-1 flex-col">
        <span>{title}</span>
        <span className="text-muted-foreground text-xs">{hint}</span>
      </div>
      {children}
    </div>
  );
}

function ReadyLine({ workspace, proposal, state }: { workspace: string; proposal: NonNullable<ProposalSummary['proposal']>; state: State }) {
  const openSettings = useContext(OpenSettingsContext);
  const { left, applied, session, at } = proposal;
  const done = applied === 0 ? t('proposal.unchanged') : tPlural('proposal.applied', applied, { n: applied });
  return (
    <Line isBoxed title={t('proposal.ready', { items: tPlural('proposal.items', left, { n: left }) })} hint={t('proposal.ready.hint', { who: sessionWho(state, session), time: sinceText(at), done })}>
      <Button type="button" size="sm" className="shrink-0" onClick={() => openSettings?.({ section: 'workspaces', proposal: workspace })}>{t('proposal.review')}</Button>
    </Line>
  );
}

function AskedLine({ asked, state, ask }: { asked: ProposalAsked; state: State; ask: Ask }) {
  const { at, session } = asked;
  const found = askedSession(state, asked);
  const who = sessionWho(state, session, at);
  const open = { state, session, at };
  if (found.status === 'reading') {
    return <Line mark={<span className="text-working"><Spinner /></span>} title={t('proposal.reading')} hint={t('proposal.reading.hint', { who, time: sinceText(at) })}><OpenSessionButton {...open} variant="outline" /></Line>;
  }
  if (found.status === 'waiting') {
    return <Line mark={<span aria-hidden="true" className="mx-1 size-2 shrink-0 rounded-full bg-waiting" />} title={t('proposal.waiting')} hint={t('proposal.waiting.hint', { who })}><OpenSessionButton {...open} variant="default" /></Line>;
  }
  return (
    <Line mark={<CircleAlertIcon aria-hidden="true" className="size-4 shrink-0" />} title={t('proposal.ended')} hint={t(found.status === 'ended' && found.sessionId === undefined ? 'proposal.ended.hint.gone' : 'proposal.ended.hint', { who })}>
      <OpenSessionButton {...open} variant="ghost" />
      <AskButton ask={ask} variant="outline" />
    </Line>
  );
}

function StateLine({ summary, state, ask }: { summary: ProposalSummary; state: State; ask: Ask }) {
  const { workspace, asked, proposal } = summary;
  const isOffered = useIsOffered(workspace);
  const shown = rowState(summary, asked && askedSession(state, asked), isOffered);
  if (shown === 'ready' && proposal !== undefined) return <ReadyLine workspace={workspace} proposal={proposal} state={state} />;
  if (shown === 'offer') {
    return (
      <Line isBoxed title={t('proposal.offer')} hint={t('proposal.offer.hint')}>
        <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => closeOffer(workspace)}>{t('proposal.notNow')}</Button>
        <AskButton ask={ask} variant="default" />
      </Line>
    );
  }
  if (shown !== 'quiet' && asked !== undefined) return <AskedLine asked={asked} state={state} ask={ask} />;
  return <Line isQuiet title={t('proposal.quiet')} hint={t('proposal.quiet.hint')}><AskButton ask={ask} variant="outline" /></Line>;
}

/** Where a saved workspace's proposal stands (#1410), on its card. workspace: the saved name, since a rename still being typed changes nothing.
 *  Nothing before the state and the first read of the summaries: an asked session would read as ended for that moment. */
export function ProposalRow({ workspace, state }: { workspace: string; state?: State }) {
  const summaries = useProposalSummaries();
  const ask = useAsk(workspace);
  if (summaries === undefined || state === undefined) return null;
  return (
    <div className="flex flex-col gap-2 border-t pt-4">
      <StateLine summary={summaries.find((s) => s.workspace === workspace) ?? { workspace }} state={state} ask={ask} />
      {ask.problem !== undefined && <p role="alert" className="text-destructive text-xs">{ask.problem}</p>}
    </div>
  );
}
