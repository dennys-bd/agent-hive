// What a distro has (#1324): its tools and agents with their versions, by one wsl.exe call through a fresh login shell and without the
// helper. So a distro with no node, or an old one, is read too, and a PATH changed since the helper started is seen without ending what runs.
import { AGENTS, distroDirs, isWindowsDrive } from '../agents.js';
import type { MachineExec } from '../machine.js';
import { AGENT_IDS, type AgentAvailability, type MachineTool, type MachineToolName, TOOL_NAMES } from '../types.js';
import { LOGIN_SHELL } from './helper-install.js';

export const READ_TIMEOUT_MS = 15_000; // the whole call; each --version has 5 s of its own where the distro has timeout
const TOOLS: readonly MachineToolName[] = [...TOOL_NAMES, 'node'];
const COMMANDS = [...TOOLS, ...AGENT_IDS.map((id) => AGENTS[id].command)];
const END_LINE = 'end=';

/** What the machine keeps of a read. path: the folders searched, then the Windows drives', so a shim of Windows never wins over the distro's own. */
export interface DistroTools { tools: MachineTool[]; agents: AgentAvailability[]; path: string }

// Fixed text, as helper-install.ts' lines: nothing of the user's is in them, and none has a backslash, which Git's sh.exe collapses.
/** agentsOnPath's folders in sh: distroDirs is its twin, and a test compares them. */
export const KEEP_LINE = 'keep() { case "$1" in /mnt/[a-zA-Z]|/mnt/[a-zA-Z]/*) return 1;; /*) return 0;; *) return 1;; esac; };';
/** Under LOGIN_SHELL: fd 1 given back, then the script in sh, since a login shell that is zsh does not split $PATH. /bin/sh by its path: the user's PATH may lack it. */
export const INNER_LINE = 'exec 1>&3 3>&-; exec /bin/sh -c "$1" sh';
// Only builtins and the commands asked: PATH is the user's, whatever it holds. The probes run at once, each writing one short line, and the
// end mark says the answer is whole
export const TOOLS_SCRIPT = [
  'echo "path=$PATH"; echo "home=$HOME"; set -f; IFS=:;',
  KEEP_LINE,
  'find_in() { for d in $PATH "$HOME/.local/bin"; do if keep "$d" && [ -f "$d/$1" ] && [ -x "$d/$1" ]; then echo "$d/$1"; return 0; fi; done; };',
  'bounded() { if command -v timeout >/dev/null 2>&1; then timeout 5 "$@"; else "$@"; fi; };',
  'probe() { f=$(find_in "$1"); [ -n "$f" ] || return 0; bounded "$f" --version </dev/null 2>/dev/null | { IFS= read -r v; echo "$1=$v"; }; };',
  `for n in ${COMMANDS.join(' ')}; do probe "$n" & done; wait; echo ${END_LINE}`,
].join(' ');

/** The script's answer, every command in a fixed order; undefined without the end mark, so a cut answer never reads as missing tools. */
export function parseDistroTools(stdout: string): DistroTools | undefined {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
  if (lines.at(-1) !== END_LINE) return undefined;
  const values = new Map(lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).trim()] as const));
  const [path, home] = [values.get('path'), values.get('home')];
  if (path === undefined || home === undefined) return undefined;
  const found = (command: string): { available: boolean; version?: string } => {
    const version = values.get(command);
    return version ? { available: true, version } : { available: version !== undefined };
  };
  return {
    tools: TOOLS.map((tool) => ({ tool, ...found(tool) })),
    agents: AGENT_IDS.map((agent) => ({ agent, ...found(AGENTS[agent].command) })),
    path: [...distroDirs(path, home), ...path.split(':').filter(isWindowsDrive)].join(':'),
  };
}

/** One read over the distro's wsl.exe runner. Never rejects: undefined is a read that failed, whose reason is of no use to the page. */
export async function readDistroTools(exec: MachineExec): Promise<DistroTools | undefined> {
  try {
    const { stdout } = await exec('sh', ['-c', LOGIN_SHELL, 'sh', INNER_LINE, TOOLS_SCRIPT], { timeout: READ_TIMEOUT_MS });
    return parseDistroTools(stdout);
  } catch {
    return undefined;
  }
}
