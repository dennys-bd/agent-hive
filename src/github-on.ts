// Which machine's gh a GitHub call runs on (#1329): a PR's, by the activity that holds it, and the client each machine gives. The machine is
// bound while the PR's url is known, since a write carries only a node id.
import { workspaceByName } from './config.js';
import type { MachineFor } from './machine.js';
import { type RepoRef, recordWorkspace } from './repos/repositories.js';
import { cliGql, cliGqlJson, type Exec as GhExec, type GqlJson, machineGhExec } from './sources/github-gql.js';
import { type Config, type Gql, LOCAL_MACHINE, type MachineId, type State } from './types.js';

/** gh as one machine runs it: the reads, the writes over stdin and the bare call. */
export interface GithubClient { gql: Gql; gqlJson: GqlJson; gh: GhExec }
/** The client of a machine. 'local' answers the server's own, untouched. */
export type GithubOn = (machine: MachineId) => GithubClient;
/** The client of a PR, by machineOfPr; ref: the listed repository, for a PR no record holds. */
export type GithubFor = (url: string, ref?: Pick<RepoRef, 'workspace'>) => GithubClient;

export const clientOf = (gh: GhExec): GithubClient => ({ gql: cliGql(gh), gqlJson: cliGqlJson(gh), gh });

/** The machine of a PR: its live activity's, else that of the workspace of a task whose record holds it, else the listed repository's
 *  workspace's, else the host. */
export function machineOfPr(
  state: Pick<State, 'tasks' | 'activities' | 'activityRecords'>, config: Pick<Config, 'comb'>, url: string, ref?: Pick<RepoRef, 'workspace'>,
): MachineId {
  const holding = state.activityRecords.filter((record) => (record.prs ?? []).some((pr) => pr.url === url));
  const live = holding.flatMap((record) => state.activities.filter((a) => a.id === record.id))[0];
  if (live !== undefined) return live.machine ?? LOCAL_MACHINE; // frozen at its birth, like the worktree it works in
  const names = [...holding.map((record) => recordWorkspace(config, state, record)), ref?.workspace];
  return names.map((name) => workspaceByName(config, name)).find((workspace) => workspace !== undefined)?.machine ?? LOCAL_MACHINE;
}

export function createGithubOn({ local, machineFor }: { local: GithubClient; machineFor: MachineFor }): GithubOn {
  const clients = new Map<MachineId, GithubClient>([[LOCAL_MACHINE, local]]);
  return (machine) => {
    const made = clients.get(machine) ?? clientOf(machineGhExec(machineFor({ machine })));
    clients.set(machine, made);
    return made;
  };
}

/** One group per key (a machine, or its client, made once per machine), in first-seen order, each group's urls in the order given: a poll
 *  asks each machine once. */
export function groupByMachine<K>(urls: readonly string[], machineOf: (url: string) => K): [K, string[]][] {
  const groups = new Map<K, string[]>();
  for (const url of urls) {
    const key = machineOf(url);
    groups.set(key, [...(groups.get(key) ?? []), url]);
  }
  return [...groups];
}
