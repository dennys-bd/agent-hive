import { createDetected, type Detected } from '../../src/detected.js';
import type { AgentAvailability, ToolAvailability } from '../../src/types.js';

/** A holder that answers these lists before and after any check again: what a test hands where the boot's detection would run (#657). */
export function fixedDetected(agents: AgentAvailability[], tools: ToolAvailability[] = []): Detected {
  const lists = { agents, tools };
  return createDetected(async () => lists, lists);
}
