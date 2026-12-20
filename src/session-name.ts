// How the Hive names a session (#1267): the one place its words are put together, for the page and the runs. Page-safe: no Node import. The
// session's own name in its agent never changes; this is only what the Hive shows.
import { agentName } from './agents.js';
import { SESSION_ID_CHARS } from './tasks.js';
import type { AgentId, Session } from './types.js';

/** What names a session: its agent, its specialized agent, and its id and /rename title once known. */
export interface SessionIdentity { agent: AgentId; specializedAgent?: string; id?: string; name?: string }

const joined = (parts: (string | undefined)[], separator: string): string => parts.filter((part) => part !== undefined).join(separator);
const shortId = (id: string | undefined): string | undefined => id?.slice(0, SESSION_ID_CHARS);

/** What an agent's mark sits beside: `designer` for hive:designer, the agent's name when there is none. */
export const shortName = ({ agent, specializedAgent }: SessionIdentity): string =>
  (specializedAgent === undefined ? agentName(agent) : specializedAgent.slice(specializedAgent.indexOf(':') + 1));

/** The same where no mark says the agent: `claude designer`, or `claude`. */
export const agentWords = (who: SessionIdentity): string => (who.specializedAgent === undefined ? agentName(who.agent) : `${agentName(who.agent)} ${shortName(who)}`);

/** A session's /rename title, else the head of its id; undefined before its id is known. */
export const idOrTitle = ({ id, name }: Pick<SessionIdentity, 'id' | 'name'>): string | undefined => name ?? shortId(id);

/** A session in a sentence: `claude designer 750fe5b0`. */
export const plainName = (who: SessionIdentity): string => joined([agentWords(who), idOrTitle(who)], ' ');

/** A session as its tab reads: `designer · 750fe5b0`. */
export const tabName = (who: SessionIdentity): string => joined([shortName(who), idOrTitle(who)], ' · ');

/** The tooltip of every place that names a session, holding what a narrow one cuts: `claude · hive:designer · 750fe5b0 · <title>`. */
export const fullIdentity = (who: SessionIdentity): string => joined([agentName(who.agent), who.specializedAgent, shortId(who.id), who.name], ' · ');

/** A kept session's identity: its specialized agent is what it was launched with (#257, #907). */
export const identityOf = ({ id, name, agent, launch }: Pick<Session, 'id' | 'name' | 'agent' | 'launch'>): SessionIdentity => ({
  agent, id,
  ...(launch?.specializedAgent === undefined ? {} : { specializedAgent: launch.specializedAgent }),
  ...(name === undefined ? {} : { name }),
});
