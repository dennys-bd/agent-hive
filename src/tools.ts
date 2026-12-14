// The tools the Hive runs besides the agents (#657): found or not, with the first line of `--version`. Nothing is required, so a missing one
// is only reported. Page-safe (types only): agents.ts, which the page imports, probes its agents through `probe` too.
import { TOOL_NAMES, type Exec, type ToolAvailability } from './types.js';

/** How long one `--version` may run (#657): a CLI that hangs reads as not found, and a check again never waits on it. */
export const VERSION_TIMEOUT_MS = 5_000;

export interface Probed { available: boolean; version?: string }

const firstLine = (stdout: string): string | undefined => stdout.split(/\r?\n/, 1)[0]?.trim() || undefined;

/** `<command> --version` through `exec`: found with its first line, or not found on any rejection, a timeout or a name found nowhere
 *  included. The rejection is the answer, so it is not logged. */
export async function probe(exec: Exec, command: string): Promise<Probed> {
  try {
    const { stdout } = await exec(command, ['--version'], { timeout: VERSION_TIMEOUT_MS });
    const version = firstLine(stdout);
    return version === undefined ? { available: true } : { available: true, version };
  } catch {
    return { available: false };
  }
}

/** Every tool, in parallel, in TOOL_NAMES order. `exec` is the boot's createExec, which resolves each name through resolveExec for its
 *  platform (#633): on win32 the .exe or the .cmd runner, so this takes no platform of its own. */
export async function detectTools(exec: Exec): Promise<ToolAvailability[]> {
  const probed = await Promise.all(TOOL_NAMES.map((tool) => probe(exec, tool)));
  return TOOL_NAMES.map((tool, i) => ({ tool, ...probed[i] }));
}
