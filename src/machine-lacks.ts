// What a machine lacks, from what was read of it (#1324). Pure, and it only reports: no start is refused for a lack here.
import { agentOf } from './agents.js';
import { GIT_FOR_WINDOWS_URL } from './git-for-windows.js';
import { runsAgent } from './stage-agent.js';
import { TOOL_PAGES } from './tool-pages.js';
import {
  type AgentAvailability, type AgentId, type Config, LOCAL_MACHINE, type MachineId, type MachineLack, type MachineLogin, type MachineTool, type MachineToolName,
} from './types.js';
import { DISTRO_AGENT } from './wsl/distro-status.js';
import { isOldNode, NODE_MISSING, NODE_OLD } from './wsl/helper-install.js';

/** What was read of a machine: a member that is absent was not read, so nothing of it is lacking. */
export interface LackFacts {
  id: MachineId;
  status: string;
  used: boolean;
  tools?: readonly MachineTool[];
  agents?: readonly AgentAvailability[];
  logins?: { claude?: MachineLogin; gh?: MachineLogin };
}
/** agents: neededAgents. needsShell: the local Windows has no Git for Windows (needsOf). */
export interface LackNeeds { agents: ReadonlySet<AgentId>; needsShell: boolean }

/** The agents a workspace on `machine` may run: flows bind to no workspace, so every flow's stages count. An evaluate stage is refused off
 *  this computer, so its reviewers' and judge's agents count on the local machine only. */
export function neededAgents({ comb, defaultAgent }: Pick<Config, 'comb' | 'defaultAgent'>, machine: MachineId): Set<AgentId> {
  const stages = comb.flows.flatMap((flow) => flow.stages);
  const judged = machine === LOCAL_MACHINE ? stages.filter((s) => s.action === 'evaluate') : [];
  return new Set([
    ...stages.filter(runsAgent).map((stage) => agentOf(stage, { defaultAgent })),
    ...judged.flatMap((s) => [...(s.reviewers ?? []), ...(s.judge === undefined ? [] : [s.judge])]).map((row) => row.agent),
  ]);
}

function lacksNode({ status, tools }: LackFacts): boolean {
  if (status === NODE_MISSING || status === NODE_OLD) return true;
  const node = tools?.find((t) => t.tool === 'node');
  return node !== undefined && (!node.available || isOldNode(node.version ?? ''));
}

/** In a fixed order: git, node, the agents, gh, glab, then the logins. On a distro only claude counts among the agents: installing another
 *  would not make it run there, so the lack could never be cleared. */
export function lacksOf(facts: LackFacts, needs: LackNeeds): MachineLack[] {
  const isLocal = facts.id === LOCAL_MACHINE;
  const lack = (what: MachineToolName | AgentId, kind: MachineLack['kind'], isNeeded: boolean, url = TOOL_PAGES[what]): MachineLack =>
    ({ what, kind, level: facts.used && isNeeded ? 'blocking' : 'optional', url });
  const missing = (tool: MachineToolName, isNeeded: boolean): MachineLack[] =>
    (facts.tools?.some((t) => t.tool === tool && !t.available) ? [lack(tool, 'install', isNeeded)] : []);
  const agents = (facts.agents ?? []).filter((a) => !a.available && (isLocal || a.agent === DISTRO_AGENT));
  const loggedOut = (what: 'claude' | 'gh', isNeeded: boolean): MachineLack[] =>
    (!isLocal && facts.logins?.[what]?.loggedIn === false ? [lack(what, 'login', isNeeded)] : []);
  return [
    ...(isLocal && needs.needsShell ? [lack('git', 'install', true, GIT_FOR_WINDOWS_URL)] : missing('git', true)),
    ...(!isLocal && lacksNode(facts) ? [lack('node', 'install', true)] : []),
    ...agents.map((a) => lack(a.agent, 'install', needs.agents.has(a.agent))),
    ...missing('gh', false), ...missing('glab', false),
    ...loggedOut('claude', needs.agents.has('claude')), ...loggedOut('gh', false),
  ];
}
