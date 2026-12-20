import type { ComponentType } from 'react';
import { fullIdentity, idOrTitle, type SessionIdentity, shortName } from '../../session-name';
import { type AgentId, NEW_SESSION } from '../../types';
import { ClaudeIcon } from '@/components/ClaudeIcon';
import { CodexIcon } from '@/components/CodexIcon';
import { CopilotIcon } from '@/components/CopilotIcon';
import { useSessionIdentity } from '@/components/review-context';
import { t } from '@/i18n';

/** Each agent's own mark (#516, #591): the footer's usage group (#223) and every place a review names a session. Partial, so an agent added
 * without a logo still reads, by its name. */
export const AGENT_ICON: Partial<Record<AgentId, ComponentType<{ className?: string }>>> = { claude: ClaudeIcon, codex: CodexIcon, copilot: CopilotIcon };

/** Each agent's own colour (#669), on its mark only, applied by AgentIcon; the footer draws AGENT_ICON itself.
 * Partial, so an agent without one keeps currentColor. */
export const AGENT_COLOR: Partial<Record<AgentId, string>> = { claude: 'text-agent-claude', codex: 'text-agent-codex', copilot: 'text-agent-copilot' };

const MARK = 'size-3.5 shrink-0';

/** The agent's icon in its own colour (#516, #925, #1267), or nothing for an agent without one: every place that shows it names the agent or
 * the session beside it. */
export function AgentIcon({ agent, className = MARK }: { agent: AgentId; className?: string }) {
  const Icon = AGENT_ICON[agent];
  return Icon === undefined ? null : <Icon className={`${className} ${AGENT_COLOR[agent] ?? ''}`} />;
}

// One 18px line of a box that wraps: the id or title wants REST_CH, so when that no longer fits it wraps whole to a second line the box hides,
// and the name, which never shrinks together with it, then ends in an ellipsis on its own
const NAME_LINE = 'flex h-[18px] min-w-0 flex-auto flex-wrap gap-x-1.5 overflow-hidden leading-[18px]';

// Never more than the text has: a box sized by its content is only as wide as the text, so a wider basis would wrap an 8-character id away
// with room to spare
const REST_CH = 9;
const restBasis = (rest: string): string => `${Math.min(REST_CH, rest.length)}ch`;

interface SessionNameProps {
  who: SessionIdentity;
  tail?: string; // in the id's place while it is not known
  isPicker?: boolean; // the name in the foreground, the rest muted: what a choice is made by
  isTight?: boolean; // beside a word that shrinks too (the sidebar's status): the id asks for no room of its own, so it goes before that word is cut
  title?: string; className?: string;
}

/** A session by its agent's mark (#1267): the mark, its specialized agent's short name or its agent's, then its title or id, which goes first
 * when there is no room. Its tooltip holds the whole identity. */
export function SessionName({ who, tail, isPicker = false, isTight = false, title = fullIdentity(who), className = '' }: SessionNameProps) {
  const known = idOrTitle(who);
  const rest = known ?? tail;
  return (
    <span title={title} className={`inline-flex min-w-0 items-center gap-1.5 ${className}`}>
      <AgentIcon agent={who.agent} />
      <span className={NAME_LINE}>
        <span className={`max-w-full flex-none truncate ${isPicker ? 'text-foreground' : ''}`}>{shortName(who)}</span>
        {rest !== undefined && (
          <>
            {' '}
            <span style={{ flexBasis: restBasis(rest) }} className={`min-w-0 shrink grow truncate ${isTight ? 'w-0' : ''} ${known === undefined ? '' : 'font-mono'} ${isPicker ? 'text-muted-foreground' : ''}`}>{rest}</span>
          </>
        )}
      </span>
    </span>
  );
}

/** A session a picker offers (#591, #925): its SessionName, found by id in the review pane; nova sessão for a new one. Outside a
 * pane the caller has the identity, and draws SessionName itself. */
export function SessionLabel({ id }: { id: string }) {
  const who = useSessionIdentity(id);
  return id === NEW_SESSION ? <>{t('review.newSession')}</> : <SessionName who={who} isPicker />;
}

/** A mention chip (#591), drawn by a field's backdrop over its own text (chipText): @, the icon of the agent session `id` ran (#925) over the
 * em space the text keeps for it, ·, four characters of the id; on ring at 15%. In the field's font and without padding, so it is exactly as
 * wide as that text and the caret after it stays true; the ring's shadow pads it without taking room. It has no room for the specialized agent,
 * so its tooltip says it (#1267); over a field it gets no pointer, so only a sent message's shows. */
export function SessionChip({ id, text }: { id: string; text: string }) {
  const who = useSessionIdentity(id);
  return (
    <span data-slot="mention-chip" title={id === NEW_SESSION ? undefined : fullIdentity(who)} className="rounded-sm bg-ring/15 text-ring ring-2 ring-ring/15">
      {text.slice(0, 1)}<span className="relative">{text.slice(1, 2)}<AgentIcon agent={who.agent} className="absolute inset-0 m-auto size-[1em]" /></span>{text.slice(2)}
    </span>
  );
}
