// The run after a block (#1196), checked on disk before it launches: a block can outlast the agent's transcript cleanup, and a resume with no
// transcript exits at once. The reducer cannot read files, so the server turns the run into the stage's own here.
import { AGENTS, ranAgent } from './agents.js';
import type { Logger } from './log.js';
import type { Machine } from './machine.js';
import { cwdsOf } from './server-exit.js';
import { findTranscript } from './transcript.js';
import type { Effect } from './types.js';

type SpawnEffect = Extract<Effect, { type: 'spawn' }>;
const SHORT_ID = 8;

/** `effect` as it launches in `cwd`: a blocked session whose transcript is gone becomes a new one under the same id, told the stage's prompt.
 * Only for an agent that takes the id the Hive chose: Codex would open another, which nothing records. A check that throws counts as found, as
 * exitEvent's does (#586): one that cannot run never throws a conversation away. Any other run comes back as it is. */
export async function launchable(effect: SpawnEffect, machine: Machine, cwd: string, log: Pick<Logger, 'info'>): Promise<SpawnEffect> {
  const agent = ranAgent(effect.worker);
  const id = effect.activity.sessionId;
  if (effect.run !== 'unblocked' || id === undefined || !AGENTS[agent].canChooseSessionId) return effect;
  try {
    if ((await findTranscript(machine, await cwdsOf(machine, cwd), id, agent)) !== undefined) return effect;
  } catch {
    return effect;
  }
  log.info(`blocked session ${id.slice(0, SHORT_ID)} of #${effect.task.item.id} has no transcript: a new session runs the stage`);
  return { ...effect, run: 'stage', session: 'new' };
}
