// Where to get each agent and tool (#657): its install page and one line per OS, shown as text for the user to copy; the Hive runs none.
// The design handoff of tour.hv.html is authoritative for these lines.
import type { AgentId, ToolName } from '../../../types';
import { isMac, isWindows } from '@/lib/shortcut-bindings';

export type InstallOs = 'mac' | 'linux' | 'windows';
export interface InstallGuide { url: string; commands: Record<InstallOs, string> }

const everywhere = (line: string): Record<InstallOs, string> => ({ mac: line, linux: line, windows: line });

export const INSTALL: Record<AgentId | ToolName, InstallGuide> = {
  claude: { url: 'https://docs.claude.com/en/docs/claude-code/setup', commands: { mac: 'curl -fsSL https://claude.ai/install.sh | bash', linux: 'curl -fsSL https://claude.ai/install.sh | bash', windows: 'irm https://claude.ai/install.ps1 | iex' } },
  codex: { url: 'https://github.com/openai/codex', commands: everywhere('npm install -g @openai/codex') },
  copilot: { url: 'https://github.com/github/copilot-cli', commands: everywhere('npm install -g @github/copilot') },
  git: { url: 'https://git-scm.com/downloads', commands: { mac: 'xcode-select --install', linux: 'sudo apt install git', windows: 'winget install --id Git.Git -e' } },
  gh: { url: 'https://cli.github.com', commands: { mac: 'brew install gh', linux: 'sudo apt install gh', windows: 'winget install --id GitHub.cli -e' } },
  glab: { url: 'https://gitlab.com/gitlab-org/cli', commands: { mac: 'brew install glab', linux: 'sudo apt install glab', windows: 'winget install --id GLab.GLab -e' } },
};

/** The OS the window runs on, for the guidance it shows. */
export function installOs(): InstallOs {
  if (isMac()) return 'mac';
  return isWindows() ? 'windows' : 'linux';
}
