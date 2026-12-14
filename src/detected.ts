// What this machine has (#657): the agents and the tools, detected on boot and again on the tour's check again. One holder, read at the time
// of use by every reader (the spawn's machine, the refusals, GET /settings), so a CLI installed mid-tour shows at once with no restart.
import type { AgentAvailability, ToolAvailability } from './types.js';

export interface DetectedLists { agents: AgentAvailability[]; tools: ToolAvailability[] }

export interface Detected {
  agents(): AgentAvailability[];
  tools(): ToolAvailability[];
  /** The detection again; one already running is joined, so two clicks run it once. */
  recheck(): Promise<DetectedLists>;
}

export function createDetected(detect: () => Promise<DetectedLists>, initial: DetectedLists = { agents: [], tools: [] }): Detected {
  let last = initial;
  let running: Promise<DetectedLists> | undefined;
  return {
    agents: () => last.agents,
    tools: () => last.tools,
    recheck: () => {
      running ??= detect()
        .then((next) => { last = next; return next; })
        .finally(() => { running = undefined; });
      return running;
    },
  };
}
