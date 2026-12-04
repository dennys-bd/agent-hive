import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitlabHttpError } from '../../src/gitlab/api.js';
import { GitlabUnreachable } from '../../src/gitlab/changes.js';
import { mergeGuard, mergeMr, MrHeadMoved, projectMethods } from '../../src/gitlab/pr-merge.js';
import { PrNotFound } from '../../src/pr-github.js';
import { fakeGitlabApi } from '../fake-gitlab.js';

const PATH = 'acme/platform/app';
const PROJECT = 'projects/acme%2Fplatform%2Fapp';
const MR = `${PROJECT}/merge_requests/7`;
const HEAD = 'a'.repeat(40);
// GET …/merge_requests/:iid as GitLab's REST answers it, trimmed to what the guard reads plus a field it ignores
const REST_MR: Record<string, unknown> = { iid: 7, title: 'MR 7', state: 'opened', sha: HEAD, draft: false, detailed_merge_status: 'mergeable', user: { can_merge: true } };
const without = (key: string): Record<string, unknown> => Object.fromEntries(Object.entries(REST_MR).filter(([name]) => name !== key));

test('mergeGuard reads the state, the head, the draft flag, the detailed merge status and can_merge; a 404 is PrNotFound, a missing field throws, no answer is GitlabUnreachable (#1061)', async () => {
  const { api, calls } = fakeGitlabApi({ [`GET ${MR}`]: REST_MR });
  assert.deepEqual(await mergeGuard(api, PATH, 7), { state: 'opened', sha: HEAD, draft: false, detailedMergeStatus: 'mergeable', canMerge: true });
  assert.deepEqual(calls, [{ method: 'GET', path: MR }]);
  const answering = (body: unknown) => fakeGitlabApi({ [`GET ${MR}`]: body }).api;
  await assert.rejects(mergeGuard(answering(new GitlabHttpError(404)), PATH, 7), PrNotFound);
  for (const key of ['state', 'sha', 'draft', 'detailed_merge_status', 'user']) {
    await assert.rejects(mergeGuard(answering(without(key)), PATH, 7), /merge guard field/, key);
  }
  await assert.rejects(mergeGuard(answering({ ...REST_MR, user: {} }), PATH, 7), /merge guard field/, 'no can_merge');
  await assert.rejects(mergeGuard(answering({ ...REST_MR, sha: null }), PATH, 7), /merge guard field/, 'an MR with no head');
  await assert.rejects(mergeGuard(answering(new TypeError('fetch failed')), PATH, 7), GitlabUnreachable);
  await assert.rejects(mergeGuard(answering(new GitlabHttpError(500)), PATH, 7), GitlabHttpError);
});

test('projectMethods reads projects/:id through methodsOf: merge with squash, a fast-forward project\'s rebase, squash alone when always; an unknown merge_method throws (#1061)', async () => {
  const { api, calls } = fakeGitlabApi({ [`GET ${PROJECT}`]: { merge_method: 'merge', squash_option: 'default_off' } });
  assert.deepEqual(await projectMethods(api, PATH), ['merge', 'squash']);
  assert.deepEqual(calls, [{ method: 'GET', path: PROJECT }]);
  const methods = (body: unknown) => projectMethods(fakeGitlabApi({ [`GET ${PROJECT}`]: body }).api, PATH);
  assert.deepEqual(await methods({ merge_method: 'ff', squash_option: 'never' }), ['rebase']);
  assert.deepEqual(await methods({ merge_method: 'rebase_merge', squash_option: 'always' }), ['squash']);
  await assert.rejects(methods({ merge_method: 'octopus', squash_option: 'never' }));
  await assert.rejects(methods(new TypeError('fetch failed')), GitlabUnreachable);
});

test('mergeMr puts the merge with the head as sha and squash always sent; GitLab\'s 409 is MrHeadMoved, another refusal its GitlabHttpError, no answer GitlabUnreachable (#1061)', async () => {
  const { api, calls } = fakeGitlabApi({ [`PUT ${MR}/merge`]: { state: 'merged' } });
  await mergeMr(api, PATH, 7, { head: HEAD, squash: false });
  await mergeMr(api, PATH, 7, { head: HEAD, squash: true });
  assert.deepEqual(calls, [
    { method: 'PUT', path: `${MR}/merge`, body: { sha: HEAD, squash: false } },
    { method: 'PUT', path: `${MR}/merge`, body: { sha: HEAD, squash: true } },
  ]);
  const merging = (answer: unknown) => mergeMr(fakeGitlabApi({ [`PUT ${MR}/merge`]: answer }).api, PATH, 7, { head: HEAD, squash: false });
  await assert.rejects(merging(new GitlabHttpError(409, 'SHA does not match HEAD of source branch')), MrHeadMoved);
  await assert.rejects(merging(new GitlabHttpError(405, '405 Method Not Allowed')), { message: 'gitlab api: HTTP 405: 405 Method Not Allowed' });
  await assert.rejects(merging(new TypeError('fetch failed')), GitlabUnreachable);
});
