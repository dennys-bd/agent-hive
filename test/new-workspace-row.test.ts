import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newWorkspaceRow } from '../src/new-workspace-row.js';
import { REPOSITORY_NAME } from '../src/new-workspace-types.js';
import { type Config, MEMORY_CAP_DEFAULT, WORKSPACE_PRESET_COLORS } from '../src/types.js';
import { workspacesAt } from './fakes.js';

const PLACE = { name: 'api', path: '/work/api', machine: 'local' as const };
const configWith = (baseBranch?: string): Pick<Config, 'baseBranch' | 'comb'> =>
  ({ comb: { workspaces: [{ ...workspacesAt('/work/hive')[0], color: WORKSPACE_PRESET_COLORS[0] }] }, ...(baseBranch === undefined ? {} : { baseBranch }) }) as unknown as Pick<Config, 'baseBranch' | 'comb'>;

test('a new workspace\'s entry has every required key, and the first colour no saved workspace uses (#1400)', () => {
  assert.deepEqual(newWorkspaceRow(PLACE, configWith()), {
    ...PLACE, color: WORKSPACE_PRESET_COLORS[1], env: {}, nestedRepos: [], notNestedRepos: [], fork: false, memoryCap: MEMORY_CAP_DEFAULT, benchmarkPrIn: 'worktree',
  });
});

test('its base branch is main only when the general one is another branch (#1400)', () => {
  assert.equal(newWorkspaceRow(PLACE, configWith('develop')).baseBranch, 'main');
  assert.equal('baseBranch' in newWorkspaceRow(PLACE, configWith('main')), false);
  assert.equal('baseBranch' in newWorkspaceRow(PLACE, configWith()), false);
});

test('a repository name takes neither another owner nor a trailing .git (#1400)', () => {
  for (const name of ['api', 'my.repo_2-x', '.github', 'api.git-tools']) assert.equal(REPOSITORY_NAME.test(name), true, name);
  for (const name of ['', 'owner/api', 'api.git', 'my api', 'café']) assert.equal(REPOSITORY_NAME.test(name), false, name);
});
