// Where to get each agent and tool on macOS and Linux (#657): its install page and a line, shown as text for the user to copy; the Hive runs none.
// On Windows and in a distro the installs routes answer the command (#1343). git, gh and glab have no line on Linux: it depends on the distro's
// package manager. The design handoff of tour.hv.html is authoritative for these lines.
import type { AgentId, ToolName } from '../../../types';
import { TOOL_PAGES } from '../../../tool-pages.js';
import { isMac, isWindows } from '@/lib/shortcut-bindings';

export type InstallOs = 'mac' | 'linux';
export interface InstallGuide { url: string; commands: Partial<Record<InstallOs, string>> }

const everywhere = (line: string): Record<InstallOs, string> => ({ mac: line, linux: line });

export const INSTALL: Record<AgentId | ToolName, InstallGuide> = {
  claude: { url: TOOL_PAGES.claude, commands: everywhere('curl -fsSL https://claude.ai/install.sh | bash') },
  codex: { url: TOOL_PAGES.codex, commands: everywhere('npm install -g @openai/codex') },
  copilot: { url: TOOL_PAGES.copilot, commands: everywhere('npm install -g @github/copilot') },
  git: { url: TOOL_PAGES.git, commands: { mac: 'xcode-select --install' } },
  gh: { url: TOOL_PAGES.gh, commands: { mac: 'brew install gh' } },
  glab: { url: TOOL_PAGES.glab, commands: { mac: 'brew install glab' } },
};

/** The OS the window runs on, for the guidance it shows; undefined on Windows, which has none here. */
export function installOs(): InstallOs | undefined {
  if (isWindows()) return undefined;
  return isMac() ? 'mac' : 'linux';
}
