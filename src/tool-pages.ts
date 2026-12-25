// Each agent's and tool's own page (#657, #1324): where a person gets it. Page-safe: the tour's guide and the server's lacks read the same ones.
import type { AgentId, MachineToolName } from './types.js';

export const TOOL_PAGES: Record<AgentId | MachineToolName, string> = {
  claude: 'https://docs.claude.com/en/docs/claude-code/setup',
  codex: 'https://github.com/openai/codex',
  copilot: 'https://github.com/github/copilot-cli',
  git: 'https://git-scm.com/downloads',
  gh: 'https://cli.github.com',
  glab: 'https://gitlab.com/gitlab-org/cli',
  node: 'https://nodejs.org/en/download',
};
