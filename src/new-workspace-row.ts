// The entry of comb.workspaces a new empty workspace is saved with (#1400).
import { NEW_WORKSPACE_BRANCH } from './new-workspace-types.js';
import { BENCHMARK_PR_IN_NEW, type Config, type MachineId, MEMORY_CAP_DEFAULT, type SettingsWorkspace } from './types.js';
import { nextWorkspaceColor } from './workspace-color.js';

/** variables and copyDocuments are the save's to fill. baseBranch only when the general one is another branch, which this repository lacks. */
export function newWorkspaceRow(place: { name: string; path: string; machine: MachineId }, { baseBranch, comb }: Pick<Config, 'baseBranch' | 'comb'>): SettingsWorkspace {
  const isOther = baseBranch !== undefined && baseBranch !== NEW_WORKSPACE_BRANCH;
  return {
    ...place, color: nextWorkspaceColor(comb.workspaces), env: {}, nestedRepos: [], notNestedRepos: [], fork: false,
    memoryCap: MEMORY_CAP_DEFAULT, benchmarkPrIn: BENCHMARK_PR_IN_NEW, ...(isOther ? { baseBranch: NEW_WORKSPACE_BRANCH } : {}),
  };
}
