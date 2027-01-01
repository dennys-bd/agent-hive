import { useContext } from 'react';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { activitiesOf } from '@/lib/activities';
import { LeaveSettingsContext } from '@/lib/open-settings';
import { askForSession } from '@/lib/open-workspace';
import { proposalSession } from '@/lib/proposal-session';
import type { ProposalSession, State } from '../../../types';

interface OpenSessionButtonProps { state: State; session: ProposalSession; at?: string; variant: 'default' | 'outline' | 'ghost' | 'link'; label?: string }

/** Leaves Settings for the session of an ask (`at`: its start) or of a proposal (#1410); nothing when there is none left to open.
 *  link (#1411): at the end of a sentence, with the separator before it, so nothing dangles when there is no button. */
export function OpenSessionButton({ state, session, at, variant, label = t('proposal.openSession') }: OpenSessionButtonProps) {
  const leave = useContext(LeaveSettingsContext);
  const target = proposalSession(state, session, at);
  // The dashboard opens it, and lists fewer activities than the state keeps: a task's with no worktree and nothing running is in none of its lists
  if (target === undefined || !activitiesOf(state).some(({ activity }) => activity.id === target.activityId)) return null;
  const isLink = variant === 'link';
  const button = <Button type="button" variant={variant} size="sm" className={isLink ? 'h-auto p-0 text-xs underline' : 'shrink-0'} onClick={() => leave(() => askForSession(target))}>{label}</Button>;
  return isLink ? <>{' · '}{button}</> : button;
}
