// What this machine has (#657): the agents and the tools, detected on boot and again on the tour's check again. One holder, read at the time
// of use by every reader (the spawn's machine, the refusals, GET /settings), so a CLI installed mid-tour shows at once with no restart.
import type { AgentAvailability, ToolAvailability } from './types.js';

export interface DetectedLists { agents: AgentAvailability[]; tools: ToolAvailability[] }

export interface Detected {
  agents(): AgentAvailability[];
  tools(): ToolAvailability[];
  /** The detection again; one already running is joined, so two clicks run it once. */
  recheck(): Promise<DetectedLists>;
  /** A detection that starts now (#1337): after an install, one already running may have looked before the installer was done. */
  redetect(): Promise<DetectedLists>;
}

export function createDetected(detect: () => Promise<DetectedLists>, initial: DetectedLists = { agents: [], tools: [] }): Detected {
  let last = initial;
  let running: Promise<DetectedLists> | undefined;
  const run = (): Promise<DetectedLists> => {
    running = detect()
      .then((next) => { last = next; return next; })
      .finally(() => { running = undefined; });
    return running;
  };
  return {
    agents: () => last.agents,
    tools: () => last.tools,
    recheck: () => running ?? run(),
    redetect: async () => {
      while (running !== undefined) await running.catch(() => undefined); // its failure is its own caller's
      return run();
    },
  };
}
