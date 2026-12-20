import { createContext, useContext } from 'react';
import { SESSION_ID_CHARS } from '../../tasks';
import { plainName, type SessionIdentity, shortName } from '../../session-name';
import { DEFAULT_AGENT, DESIGN_AGENT, type DiffScope, isNewSession, type LineAnchor, NEW_DESIGN_SESSION, type ReviewFile } from '../../types';
import { DefaultAgentContext } from '@/components/NewRunButton';
import type { CommentTarget } from '@/components/review-surface';
import { t } from '@/i18n';
import type { ReviewKey } from '@/lib/review-events';
import type { ReviewSession } from '@/lib/review-view';

/** What a diff pane's review components share (#591), and the design panel's (#113). reviewKey: the review its actions go to (#345). */
export interface ReviewPane {
  reviewKey: ReviewKey; scope: DiffScope; task: string; review: ReviewFile; sessions: ReviewSession[]; defaultSession: string;
  refresh(): void; edit(target: CommentTarget): void;
  isSending: boolean; track<T>(request: Promise<T>): Promise<T>; // the pane's sends in flight (a comment, a reply, a reenviar)
}

export const ReviewContext = createContext<ReviewPane | undefined>(undefined);

export function useReviewPane(): ReviewPane {
  const pane = useContext(ReviewContext);
  if (pane === undefined) throw new Error('useReviewPane outside a diff pane');
  return pane;
}

/** A comment box and a conversation's task (#591): on task, border, radius-lg. */
export const BOX = 'my-1 max-w-[620px] rounded-lg border bg-card p-2 font-sans text-[13px] leading-[19px]';

export const lineLabel = (anchor: Pick<LineAnchor, 'start' | 'end'>): string =>
  (anchor.start === anchor.end ? t('review.line', { n: anchor.start }) : t('review.lines', { start: anchor.start, end: anchor.end }));

/** The session `id` of the pane's task as it is named (#925, #1267): its record's; a new session, or one outside a diff pane, the default
 * agent's. */
export function useSessionIdentity(id: string): SessionIdentity {
  const pane = useContext(ReviewContext);
  const fallback = useContext(DefaultAgentContext);
  return pane?.sessions.find((s) => s.id === id) ?? { agent: fallback, id };
}

/** A recipient that is not a session yet, as the pickers name it (#591, #1266): nova sessão, or nova sessão designer. shortName only reads the
 * specialized agent here, so the agent it is given does not show. */
export const newSessionName = (id: string): string =>
  (id === NEW_DESIGN_SESSION ? t('review.newSessionOf', { agent: shortName({ agent: DEFAULT_AGENT, specializedAgent: DESIGN_AGENT }) }) : t('review.newSession'));

/** A session as plain text (#591, #1267): its agent, its specialized agent and its title or id, where no icon can sit (an alert's sentence);
 * SessionLabel is the same session with the agent's icon. A session the list does not hold has no agent to name (#925). */
export function sessionName(id: string, sessions: readonly (SessionIdentity & { id: string })[]): string {
  if (isNewSession(id)) return newSessionName(id);
  const session = sessions.find((s) => s.id === id);
  return session === undefined ? id.slice(0, SESSION_ID_CHARS) : plainName(session);
}
