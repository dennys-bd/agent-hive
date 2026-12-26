// Where each account's login runs (#1335, node 4.7 of #1311): on the machine agentMachine picks for claude or gh, asked at each start.
import { type AgentMachine, holds, type Wanted } from './agent-machine.js';
import { type ClaudeLoginPlace, type LocalClaudeDeps, localClaudePlace } from './claude-account.js';
import type { Detected } from './detected.js';
import { type GhLoginPlace, type LocalGhDeps, localGhPlace } from './github-login-gh.js';
import type { Logger } from './log.js';
import type { Machine } from './machine.js';
import { isLocal } from './machine-fs.js';
import { distroClaudePlace, distroGhPlace, type DistroLoginDeps } from './wsl/distro-login.js';
import type { IsStopped } from './wsl/stopped.js';
import type { WslDeps } from './wsl/wsl-exe.js';

export interface AccountPlacesDeps {
  detected: Pick<Detected, 'agents' | 'tools' | 'recheck'>;
  pick(wanted: Wanted): Promise<AgentMachine>;
  local: { claude: LocalClaudeDeps; gh: LocalGhDeps };
  wsl: WslDeps;
  isStopped: IsStopped;
  log: Pick<Logger, 'warn'>;
}

/** Both adds' place(): undefined when no ready machine has the tool. */
export interface AccountPlaces { claude(): Promise<ClaudeLoginPlace | undefined>; gh(): Promise<GhLoginPlace | undefined> }

export function accountPlaces({ detected, pick, local, wsl, isStopped, log }: AccountPlacesDeps): AccountPlaces {
  // The held detection is as old as the boot or the last install: one that lacks the tool looks again first, so a tool installed here since
  // is found (#1337). One that fails is no news
  const machineOf = async (wanted: Wanted): Promise<Machine | undefined> => {
    if (!holds({ agents: detected.agents(), tools: detected.tools() }, wanted)) await detected.recheck().catch(() => undefined);
    const picked = await pick(wanted);
    if ('machine' in picked) return picked.machine;
    log.warn(`account add: no ${wanted} on ${picked.asked.join(', ')}`);
    return undefined;
  };
  const inDistro = (machine: Machine): DistroLoginDeps => ({
    machine, wsl, log, spawnPty: local.claude.spawnPty, hostEnv: local.claude.env(), hostCwd: local.claude.cwd, isStopped: () => isStopped(machine.id),
  });
  return {
    claude: async () => {
      const machine = await machineOf('claude');
      if (machine === undefined) return undefined;
      return isLocal(machine) ? localClaudePlace(local.claude) : distroClaudePlace(inDistro(machine));
    },
    gh: async () => {
      const machine = await machineOf('gh');
      if (machine === undefined) return undefined;
      return isLocal(machine) ? localGhPlace(local.gh) : distroGhPlace(inDistro(machine));
    },
  };
}
