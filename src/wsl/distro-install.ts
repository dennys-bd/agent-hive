// How to install what a distro lacks (#1338): one command per tool for Debian and Ubuntu, the tool's page for any other, and the argv of
// the terminal that shows a command and runs it on Enter. Nothing here goes through the distro's helper, which needs the Node a user may
// be installing. Fixed text, as helper-install.ts' lines: nothing of a request is in it, and none has a backslash, which Git's sh.exe collapses.
import type { MachineExec } from '../machine.js';
import { TOOL_PAGES } from '../tool-pages.js';
import { AGENT_IDS, type AgentId, type DistroInstall, type MachineToolName, TOOL_NAMES } from '../types.js';
import { LOGIN_SHELL } from './helper-install.js';
import { wslVersionOf } from './wsl-version.js';

export type InstallTool = MachineToolName | AgentId;
/** What decides a distro's commands. wslVersion: null when the kernel does not say. */
export interface DistroRelease { isApt: boolean; wslVersion: 1 | 2 | null }

const READ_TIMEOUT_MS = 10_000;
const RELEASE_FILES = ['/etc/os-release', '/proc/sys/kernel/osrelease'];
// ID alone, never ID_LIKE: a derivative may not work with the repositories the commands add
const APT_ID = /^ID=["']?(?:debian|ubuntu)["']?$/;
const TOOLS: readonly InstallTool[] = [...TOOL_NAMES, 'node', ...AGENT_IDS];

// A WSL image of Debian or Ubuntu may come without curl
const CURL = 'sudo apt-get update && sudo apt-get install -y curl ca-certificates';
const GH_KEY = '/etc/apt/keyrings/githubcli-archive-keyring.gpg';
const GLAB = 'https://gitlab.com/gitlab-org/cli/-/releases';
// sudo only when npm's global folder is not the user's to write: under nvm it is, and sudo there finds no npm
const npmGlobal = (name: string): string => `if [ -w "$(npm prefix -g)/lib/node_modules" ]; then npm install -g ${name}; else sudo npm install -g ${name}; fi`;

// A script is saved and then run, never piped into a shell: a failed download would pass as a success there, and apt would then install the
// distro's own old Node. gh and glab come from their makers: the older releases' apt has no glab, and an old gh or none
const COMMANDS: Record<InstallTool, string> = {
  git: 'sudo apt-get update && sudo apt-get install -y git',
  gh: `${CURL} && f=$(mktemp) && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o "$f" && sudo install -D -m 644 "$f" ${GH_KEY} && echo "deb [arch=$(dpkg --print-architecture) signed-by=${GH_KEY}] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list && sudo apt-get update && sudo apt-get install -y gh`,
  glab: `${CURL} && u=$(curl -fsSL -o /dev/null -w "%{url_effective}" ${GLAB}/permalink/latest) && v=\${u##*/v} && d=$(mktemp -d) && curl -fsSL "${GLAB}/v$v/downloads/glab_\${v}_linux_$(dpkg --print-architecture).deb" -o "$d/glab.deb" && sudo apt-get install -y "$d/glab.deb"`,
  node: `${CURL} && f=$(mktemp) && curl -fsSL https://deb.nodesource.com/setup_24.x -o "$f" && sudo -E bash "$f" && sudo apt-get install -y nodejs`,
  claude: `${CURL} && f=$(mktemp) && curl -fsSL https://claude.ai/install.sh -o "$f" && bash "$f"`,
  codex: npmGlobal('@openai/codex'),
  copilot: npmGlobal('@github/copilot'),
};

export const isInstallTool = (value: unknown): value is InstallTool => TOOLS.some((tool) => tool === value);

/** os-release's lines, then the kernel's one, as readRelease's cat prints them. */
export function parseRelease(stdout: string): DistroRelease {
  const lines = stdout.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  return { isApt: lines.some((line) => APT_ID.test(line)), wslVersion: wslVersionOf(() => lines.at(-1) ?? '') };
}

/** One read over the distro's wsl.exe runner. Never rejects: undefined is a read that failed. */
export async function readRelease(exec: MachineExec): Promise<DistroRelease | undefined> {
  try {
    return parseRelease((await exec('cat', RELEASE_FILES, { timeout: READ_TIMEOUT_MS })).stdout);
  } catch {
    return undefined;
  }
}

// WSL 1's kernel refuses the segment alignment of Node 24's x64 build (Exec format error): the command would end well and leave a node that never runs
const hasCommand = (tool: InstallTool, release: DistroRelease | undefined): boolean =>
  release?.isApt === true && !(tool === 'node' && release.wslVersion === 1);

/** Every tool, in a fixed order, with its page and, where there is one, its command. */
export const installsFor = (release: DistroRelease | undefined): DistroInstall[] =>
  TOOLS.map((tool) => ({ tool, url: TOOL_PAGES[tool], ...(hasCommand(tool, release) && { command: COMMANDS[tool] }) }));

/** Under LOGIN_SHELL: fd 1 given back, the home, then the script in sh, whatever the login shell is. $1 the script, $2 the command, $3 the prompt. */
export const INNER_LINE = 'exec 1>&3 3>&-; cd; exec /bin/sh -c "$1" sh "$2" "$3"';
/** $1 the command, $2 the prompt. Only an empty line runs it: text typed before Enter reads as a change of mind, and the line cannot be edited. */
export const INSTALL_SCRIPT = 'echo "$2"; echo; echo "$1"; echo; IFS= read -r answer || exit 130; [ -z "$answer" ] || exit 130; exec /bin/sh -c "$1"';

/** What wsl.exe --exec runs: the command shown under the prompt, and run on Enter with the terminal as its own. */
export const installArgv = (command: string, prompt: string): string[] => ['sh', '-c', LOGIN_SHELL, 'sh', INNER_LINE, INSTALL_SCRIPT, command, prompt];
