import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitlabHttpError } from '../../src/gitlab/api.js';
import { GitlabUnreachable } from '../../src/gitlab/changes.js';
import { discussionThread, editMr, mrGuard, postNote, replyToThread, resolveThread, UnknownThread } from '../../src/gitlab/pr-writes.js';
import { PrNotFound } from '../../src/pr-github.js';
import { fakeGitlabApi } from '../fake-gitlab.js';

const PROJECT = 'acme/platform/app';
const MR = 'projects/acme%2Fplatform%2Fapp/merge_requests/7';
const UPDATED = '2026-10-05T10:00:00.000Z';
const HEAD = 'a'.repeat(40);
const THREAD = 'd'.repeat(40);
const DISCUSSION = `${MR}/discussions/${THREAD}`;
const DIFF_NOTE = { id: 501, type: 'DiffNote', resolvable: true, position: { position_type: 'text', new_path: 'a.txt', new_line: 1 } };

test('mrGuard reads the MR\'s state, updated_at, head sha and author; a 404 is PrNotFound, an answer without one of them throws, a fetch with no answer is GitlabUnreachable (#1059, #1060)', async () => {
  const { api, calls } = fakeGitlabApi({ [`GET ${MR}`]: { state: 'merged', updated_at: UPDATED, sha: HEAD, author: { username: 'bia' } } });
  assert.deepEqual(await mrGuard(api, PROJECT, 7), { state: 'merged', updatedAt: UPDATED, sha: HEAD, author: 'bia' });
  assert.deepEqual(calls, [{ method: 'GET', path: MR }]);
  await assert.rejects(mrGuard(fakeGitlabApi({ [`GET ${MR}`]: new GitlabHttpError(404) }).api, PROJECT, 7), PrNotFound);
  const partial = [
    { state: 'opened' },
    { state: 'opened', updated_at: UPDATED, author: { username: 'bia' } },
    { state: 'opened', updated_at: UPDATED, sha: HEAD },
    { state: 'opened', updated_at: UPDATED, sha: HEAD, author: {} },
  ];
  for (const body of partial) {
    await assert.rejects(mrGuard(fakeGitlabApi({ [`GET ${MR}`]: body }).api, PROJECT, 7), /no state, updated_at, sha or author/, JSON.stringify(body));
  }
  await assert.rejects(mrGuard(fakeGitlabApi({ [`GET ${MR}`]: new TypeError('fetch failed') }).api, PROJECT, 7), GitlabUnreachable);
  await assert.rejects(mrGuard(fakeGitlabApi({ [`GET ${MR}`]: new GitlabHttpError(500) }).api, PROJECT, 7), GitlabHttpError);
});

test('a note posts its body, an edit puts only the fields asked with the body as description, a reply posts to its discussion, a resolve puts resolved (#1059)', async () => {
  const { api, calls } = fakeGitlabApi({
    [`POST ${MR}/notes`]: { id: 9 }, [`PUT ${MR}`]: { iid: 7 }, [`POST ${DISCUSSION}/notes`]: { id: 10 },
    [`PUT ${DISCUSSION}?resolved=true`]: {}, [`PUT ${DISCUSSION}?resolved=false`]: {},
  });
  await postNote(api, PROJECT, 7, 'looks good');
  await editMr(api, PROJECT, 7, { title: 'Renamed' });
  await editMr(api, PROJECT, 7, { body: 'new text' });
  await editMr(api, PROJECT, 7, { title: 'Both', body: 'both' });
  await replyToThread(api, PROJECT, 7, THREAD, 'agreed');
  await resolveThread(api, PROJECT, 7, THREAD, true);
  await resolveThread(api, PROJECT, 7, THREAD, false);
  assert.deepEqual(calls, [
    { method: 'POST', path: `${MR}/notes`, body: { body: 'looks good' } },
    { method: 'PUT', path: MR, body: { title: 'Renamed' } },
    { method: 'PUT', path: MR, body: { description: 'new text' } },
    { method: 'PUT', path: MR, body: { title: 'Both', description: 'both' } },
    { method: 'POST', path: `${DISCUSSION}/notes`, body: { body: 'agreed' } },
    { method: 'PUT', path: `${DISCUSSION}?resolved=true` },
    { method: 'PUT', path: `${DISCUSSION}?resolved=false` },
  ]);
  await assert.rejects(postNote(fakeGitlabApi({ [`POST ${MR}/notes`]: new TypeError('fetch failed') }).api, PROJECT, 7, 'x'), GitlabUnreachable);
  await assert.rejects(postNote(fakeGitlabApi({ [`POST ${MR}/notes`]: new GitlabHttpError(403, '403 Forbidden') }).api, PROJECT, 7, 'x'), { message: 'gitlab api: HTTP 403: 403 Forbidden' });
});

test('discussionThread answers a resolvable diff discussion\'s id; a malformed id (no call), a 404, a general discussion or a non-resolvable note is UnknownThread (#1059)', async () => {
  const { api, calls } = fakeGitlabApi({ [`GET ${DISCUSSION}`]: { id: THREAD, notes: [DIFF_NOTE] } });
  assert.equal(await discussionThread(api, PROJECT, 7, THREAD), THREAD);
  for (const id of ['D'.repeat(40), 'abc', 'PRRT_kwDOA', `${'d'.repeat(39)}/`]) await assert.rejects(discussionThread(api, PROJECT, 7, id), UnknownThread);
  assert.deepEqual(calls, [{ method: 'GET', path: DISCUSSION }], 'a malformed id never reaches GitLab');
  const answering = (body: unknown) => fakeGitlabApi({ [`GET ${DISCUSSION}`]: body }).api;
  await assert.rejects(discussionThread(answering(new GitlabHttpError(404)), PROJECT, 7, THREAD), UnknownThread);
  await assert.rejects(discussionThread(answering({ id: THREAD, notes: [{ id: 1, type: null, resolvable: false }] }), PROJECT, 7, THREAD), UnknownThread);
  await assert.rejects(discussionThread(answering({ id: THREAD, notes: [{ ...DIFF_NOTE, resolvable: false }] }), PROJECT, 7, THREAD), UnknownThread);
  await assert.rejects(discussionThread(answering(new TypeError('fetch failed')), PROJECT, 7, THREAD), GitlabUnreachable);
});
