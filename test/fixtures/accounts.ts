import type { TestContext } from 'node:test';
import type { AccountEnvDeps } from '../../src/account-env.js';
import type { Workspace } from '../../src/types.js';
import { runners } from '../../src/agents/registry.js';

/** gh with no login (#962): Copilot's check refuses it as copilot/missing before anything is fetched. */
export const LOGGED_OUT: AccountEnvDeps['machineGithub'] = { login: async () => '', token: async () => { throw new Error('gh has no login'); } };

/** No GitLab origin (#1049): every workspace's origin read as off GitLab, so no run gets the GitLab pair. */
export const OFF_GITLAB: AccountEnvDeps['gitlabOrigin'] = async () => undefined;

/** No account selected, an empty credential store, gh logged out and no GitLab origin (#953, #962, #1049): every run on the machine's login. */
export const NO_ACCOUNTS: AccountEnvDeps = { accounts: {}, credentials: async () => ({}), machineGithub: LOGGED_OUT, gitlabOrigin: OFF_GITLAB };

/** A Copilot run on the machine's login with no check (#962), for a test about something else: it must reach neither gh nor GitHub. */
export function copilotOnMachine(t: TestContext): void {
  t.mock.method(runners.copilot, 'accountEnv', async () => ({ env: {} }));
}

/** A workspace for the GitLab provider's tests (#1049): the seam reads only its name and path, through gitlabOrigin. */
export const APP_WORKSPACE: Workspace = {
  name: 'app', path: '/repo/app', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)',
};
