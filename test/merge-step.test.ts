import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type MergeRead, mergeStep } from '../src/merge-step.js';
import { readGithubMerge } from '../src/server-pr-github.js';
import { readGitlabMerge } from '../src/server-pr-gitlab.js';
import { fakeGitlabApi } from './fake-gitlab.js';
import { GL_MR, job, mrCi, pipeline } from './fixtures/gitlab-ci.js';

// What an approval does next with one PR (#1240), from each host's read of it.

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const PR = 'https://github.com/acme/app/pull/7';
const READ: MergeRead = { state: 'open', head: HEAD, canPush: true, methods: ['squash'], mergeState: 'clean' };

test('an open PR merges when its host allows it, waits while a check or the host is not done, and is refused for one reason else (#1240)', () => {
  const cases: [Partial<MergeRead>, ReturnType<typeof mergeStep>][] = [
    [{}, 'merge'], [{ mergeState: 'unstable' }, 'merge'], [{ mergeState: 'hooks' }, 'merge'], [{ mergeState: 'unknown' }, 'wait'],
    [{ mergeState: 'blocked', checks: 'pending' }, 'wait'], [{ mergeState: 'blocked', checks: 'failed' }, 'checks'], [{ mergeState: 'blocked' }, 'other'],
    [{ mergeState: 'behind' }, 'other'], [{ mergeState: 'draft' }, 'other'], [{ mergeState: 'conflicts' }, 'conflict'], [{ canPush: false, head: OTHER }, 'permission'], [{ head: OTHER }, 'headMoved'],
  ];
  for (const [extra, step] of cases) assert.equal(mergeStep({ ...READ, ...extra }, HEAD), step, JSON.stringify(extra));
});

const check = (status: string, conclusion: string | null): Record<string, unknown> => ({ __typename: 'CheckRun', name: 'test', status, conclusion, detailsUrl: 'https://github.com/acme/app/actions/runs/1/job/1', checkSuite: null });
const guard = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  viewer: { login: 'ana' },
  resource: {
    id: 'PR_1', state: 'OPEN', headRefOid: HEAD, updatedAt: '2026-12-19T10:00:00Z', author: { login: 'bia' }, baseRepository: { viewerPermission: 'WRITE' },
    repository: { mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: false }, ...extra,
  },
});
const ci = (mergeStateStatus: string, nodes: unknown[], required: string[] = ['test'], extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  p0: {
    mergeable: 'MERGEABLE', baseRefName: 'main', mergeStateStatus, baseRef: { refUpdateRule: { requiredStatusCheckContexts: required } },
    repository: { viewerPermission: 'WRITE' }, headCommit: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { contexts: { nodes } } } }] }, ...extra,
  },
});
const github = async (checks: unknown, own = guard()): Promise<MergeRead> =>
  readGithubMerge({ gql: async (query) => (query.includes('requiredStatusCheckContexts') ? checks : own) }, PR);

test('GitHub\'s read joins the guard, the merge state and the required checks holding it (#1240)', async () => {
  const base = { state: 'open', head: HEAD, canPush: true, methods: ['squash'], base: 'main' };
  assert.deepEqual(await github(ci('CLEAN', [])), { ...base, mergeState: 'clean' });
  assert.deepEqual(await github(ci('UNSTABLE', [check('COMPLETED', 'FAILURE')], [])), { ...base, mergeState: 'unstable' }, 'an optional failure holds nothing');
  assert.deepEqual(await github(ci('BLOCKED', [check('IN_PROGRESS', null)])), { ...base, mergeState: 'blocked', checks: 'pending' });
  assert.deepEqual(await github(ci('BLOCKED', [])), { ...base, mergeState: 'blocked', checks: 'pending' }, 'not reported yet');
  assert.deepEqual(await github(ci('BLOCKED', [check('COMPLETED', 'FAILURE')])), { ...base, mergeState: 'blocked', checks: 'failed' });
  assert.deepEqual(await github(ci('BLOCKED', [check('COMPLETED', 'SUCCESS')])), { ...base, mergeState: 'blocked' }, 'a review holds it');
  assert.deepEqual(await github(ci('BLOCKED', [], [])), { ...base, mergeState: 'blocked' }, 'no check is required: a review holds it');
  assert.deepEqual(await github(ci('BLOCKED', [check('COMPLETED', 'FAILURE')], [])), { ...base, mergeState: 'blocked' }, 'an optional failure is not the reason');
  assert.deepEqual(await github(ci('BLOCKED', [], [], { baseRef: { refUpdateRule: null } })), { ...base, mergeState: 'blocked', checks: 'pending' }, 'a rule GitHub does not show: its checks may not be there yet');
  assert.equal((await github(ci('CLEAN', []), guard({ headRefName: 'slice-1', isCrossRepository: false }))).branch, 'slice-1');
  assert.equal((await github(ci('CLEAN', []), guard({ headRefName: 'main', isCrossRepository: true }))).branch, undefined, 'a fork\'s branch is no base here');
  assert.deepEqual(await github(ci('DIRTY', [])), { ...base, mergeState: 'conflicts' });
  assert.deepEqual(await github({}, guard({ state: 'MERGED' })), { state: 'merged', head: HEAD, canPush: true, methods: ['squash'], mergeState: 'unknown' });
  await assert.rejects(github(ci('BLOCKED', [{ __typename: 'Mystery' }])), { message: 'not a readable checks answer' });
});

const MR = 'projects/acme%2Fapp/merge_requests/4';
const LINK = { host: 'gitlab.com', repository: 'acme/app', number: 4 };
async function gitlab(status: string, jobs: unknown[], mr: Record<string, unknown> = {}, flags: Record<string, unknown> = {}): Promise<MergeRead> {
  const { api } = fakeGitlabApi({
    [`GET ${MR}`]: { state: 'opened', sha: HEAD, draft: false, detailed_merge_status: status, user: { can_merge: true }, ...mr },
    'GET projects/acme%2Fapp': { merge_method: 'merge', squash_option: 'never' }, 'POST graphql': mrCi(pipeline(jobs), flags),
  });
  return readGitlabMerge({ gitlab: async () => api }, LINK, GL_MR);
}

test('GitLab\'s read takes the checks from the MR\'s jobs, and only when its one reason is the pipeline (#1240)', async () => {
  const [passed, failed, running] = ['SUCCESS', 'FAILED', 'RUNNING'].map((s) => job(1, 'build', s));
  const of = async (...args: Parameters<typeof gitlab>): Promise<unknown[]> => {
    const read = await gitlab(...args);
    return [read.mergeState, read.checks];
  };
  assert.deepEqual(await gitlab('mergeable', []), { state: 'open', head: HEAD, canPush: true, methods: ['merge'], mergeState: 'clean' });
  const ready = await gitlab('mergeable', [], { source_branch: 'slice-2', target_branch: 'slice-1', source_project_id: 3, target_project_id: 3 });
  assert.deepEqual([ready.branch, ready.base], ['slice-2', 'slice-1']);
  assert.equal((await gitlab('mergeable', [], { source_branch: 'main', target_branch: 'main', source_project_id: 9, target_project_id: 3 })).branch, undefined);
  assert.deepEqual(await of('ci_still_running', [running]), ['blocked', 'pending']);
  assert.deepEqual(await of('ci_still_running', [passed]), ['blocked', 'pending'], 'GitLab has not caught up with its jobs');
  assert.deepEqual(await of('ci_still_running', [failed]), ['blocked', 'failed']);
  assert.deepEqual(await of('ci_must_pass', [running]), ['blocked', 'pending']);
  assert.deepEqual(await of('ci_must_pass', [failed]), ['blocked', 'failed']);
  assert.deepEqual(await of('not_approved', [running]), ['blocked', undefined]);
  assert.deepEqual(await of('checking', [running]), ['unknown', undefined]);
  const conflict = await gitlab('not_approved', [], {}, { conflicts: true, targetBranch: 'main' });
  assert.deepEqual([conflict.mergeState, conflict.base], ['conflicts', 'main']);
  assert.equal((await gitlab('mergeable', [], { draft: true })).mergeState, 'draft');
  assert.deepEqual([(await gitlab('not_open', [], { state: 'merged' })).state, (await gitlab('not_open', [], { state: 'closed' })).state], ['merged', 'closed']);
  assert.deepEqual(await of('not_open', [], { state: 'locked' }), ['unknown', undefined], 'a merge in flight is waited for');
});
