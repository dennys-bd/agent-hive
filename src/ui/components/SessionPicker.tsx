import { CheckIcon, ChevronDownIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { NEW_SESSION } from '../../types';
import { newSessionName, useReviewPane } from '@/components/review-context';
import { SessionLabel } from '@/components/SessionLabel';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';
import type { ReviewSession } from '@/lib/review-view';

/** The specialized agent a pane's comments are for (#1266); newSession: the recipient that opens one of it, while one can be opened. */
interface PreferredAgent { agent: string; newSession?: string }

// Two groups, each in the list's own order
const preferredFirst = (sessions: ReviewSession[], agent: string): ReviewSession[] =>
  [...sessions.filter((s) => s.specializedAgent === agent), ...sessions.filter((s) => s.specializedAgent !== agent)];

interface SessionPickerProps { value: string; onChange(session: string): void; preferred?: PreferredAgent; children?: ReactNode }

/** The session a comment goes to (#591): opens upward, `sessões de {task}`, each session with ✓ on the picked one, then nova sessão ›.
 *  preferred (#1266): its agent's sessions come first, and its new session above the plain one. children: the trigger's text in place of the
 *  session's label (#113: the design footer's recipient line). */
export function SessionPicker({ value, onChange, preferred, children }: SessionPickerProps) {
  const pane = useReviewPane();
  const sessions = preferred === undefined ? pane.sessions : preferredFirst(pane.sessions, preferred.agent);
  const newSessions = preferred?.newSession === undefined ? [NEW_SESSION] : [preferred.newSession, NEW_SESSION];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="xs" variant="ghost" aria-label={t('review.session')} className="min-w-0 max-w-full shrink">{children ?? <SessionLabel id={value} />}<ChevronDownIcon /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        <DropdownMenuLabel>{t('review.sessionsOf', { task: pane.task })}</DropdownMenuLabel>
        {sessions.map((s) => (
          <DropdownMenuItem key={s.id} onSelect={() => onChange(s.id)}>
            <SessionLabel id={s.id} />{s.id === value && <CheckIcon aria-hidden="true" className="ml-auto" />}
          </DropdownMenuItem>
        ))}
        {newSessions.map((id) => <DropdownMenuItem key={id} onSelect={() => onChange(id)}>{`${newSessionName(id)} ›`}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
