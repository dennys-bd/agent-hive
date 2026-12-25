// Where to get each agent and tool (#657): its install page and one line per OS, shown as text for the user to copy; the Hive runs none.
// The design handoff of tour.hv.html is authoritative for these lines.
import type { AgentId, ToolName } from '../../../types';
import { TOOL_PAGES } from '../../../tool-pages.js';
import { isMac, isWindows } from '@/lib/shortcut-bindings';

export type InstallOs = 'mac' | 'linux' | 'windows';
export interface InstallGuide { url: string; commands: Record<InstallOs, string> }

const everywhere = (line: string): Record<InstallOs, string> => ({ mac: line, linux: line, windows: line });

export const INSTALL: Record<AgentId | ToolName, InstallGuide> = {
  claude: { url: TOOL_PAGES.claude, commands: { mac: 'curl -fsSL https://claude.ai/install.sh | bash', linux: 'curl -fsSL https://claude.ai/install.sh | bash', windows: 'irm https://claude.ai/install.ps1 | iex' } },
  codex: { url: TOOL_PAGES.codex, commands: everywhere('npm install -g @openai/codex') },
  copilot: { url: TOOL_PAGES.copilot, commands: everywhere('npm install -g @github/copilot') },
  git: { url: TOOL_PAGES.git, commands: { mac: 'xcode-select --install', linux: 'sudo apt install git', windows: 'winget install --id Git.Git -e' } },
  gh: { url: TOOL_PAGES.gh, commands: { mac: 'brew install gh', linux: 'sudo apt install gh', windows: 'winget install --id GitHub.cli -e' } },
  glab: { url: TOOL_PAGES.glab, commands: { mac: 'brew install glab', linux: 'sudo apt install glab', windows: 'winget install --id GLab.GLab -e' } },
};

/** The OS the window runs on, for the guidance it shows. */
export function installOs(): InstallOs {
  if (isMac()) return 'mac';
  return isWindows() ? 'windows' : 'linux';
}
