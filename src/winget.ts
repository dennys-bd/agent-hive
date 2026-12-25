// What winget installs (#1337): the one table of ids, which the job's argv and the line a screen shows both read. Page-safe: no node import.
import type { WingetTool } from './types.js';

export interface WingetPackage { id: string; name: string } // name: the product's, the same in both languages

export const WINGET: Record<WingetTool, WingetPackage> = {
  git: { id: 'Git.Git', name: 'Git for Windows' },
  claude: { id: 'Anthropic.ClaudeCode', name: 'Claude Code' },
  codex: { id: 'OpenAI.Codex', name: 'Codex' },
  copilot: { id: 'GitHub.Copilot', name: 'GitHub Copilot CLI' },
  gh: { id: 'GitHub.cli', name: 'GitHub CLI' },
  glab: { id: 'GLab.GLab', name: 'GitLab CLI' },
};

export const WINGET_TOOLS = Object.keys(WINGET) as readonly WingetTool[];

export const isWingetTool = (value: unknown): value is WingetTool => typeof value === 'string' && Object.hasOwn(WINGET, value);

// -e: without it an id may match a longer one (GitHub.Copilot.Prerelease)
const idArgs = (tool: WingetTool): string[] => ['install', '--id', WINGET[tool].id, '-e'];

/** The silent install's argv. --source winget: the store's source has an agreement of its own. */
export const wingetArgs = (tool: WingetTool): string[] =>
  [...idArgs(tool), '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements'];

/** The line a person runs by hand: without the silent flags, so they see and accept what it asks. */
export const wingetCommand = (tool: WingetTool): string => ['winget', ...idArgs(tool)].join(' ');
