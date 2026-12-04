import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitlabHttpError } from '../../src/gitlab/api.js';
import { diffOfVersion, GitlabUnreachable } from '../../src/gitlab/changes.js';
import { mrPosition, type MrRefusalReason, MrReviewRefused, postLineComment, sendMrReview } from '../../src/gitlab/pr-review.js';
import type { MrGuard } from '../../src/gitlab/pr-writes.js';
import { parseDiff } from '../../src/diff.js';
import type { LineAnchor, PrDraft } from '../../src/types.js';
import { fakeGitlabApi, type GitlabCall } from '../fake-gitlab.js';

const PROJECT = 'acme/platform/app';
const MR = 'projects/acme%2Fplatform%2Fapp/merge_requests/7';
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const START = 'c'.repeat(40);
const GUARD: MrGuard = { state: 'opened', updatedAt: '2026-10-05T10:00:00.000Z', sha: HEAD, author: 'bia' };
// GitLab's line code is Gitlab::Git.diff_line_code: "#{Digest::SHA1.hexdigest(file_path)}_#{old_pos}_#{new_pos}", file_path the new path,
// old_pos and new_pos Gitlab::Diff::Parser's running counters. sha1('src/app.ts'):
const PATH_SHA = '216381173f187cf4c2baf119193855699f4bc616';
// old: one two three four; new: one TWO extra three four. GitLab's (old_pos, new_pos) per line: (1,1) (2,2) (3,2) (3,3) (3,4) (4,5)
const HUNK = '@@ -1,4 +1,5 @@\n one\n-two\n+TWO\n+extra\n three\n four\n';
const ENTRY = { old_path: 'src/app.ts', new_path: 'src/app.ts', new_file: false, deleted_file: false, renamed_file: false, diff: HUNK };
const RENAMED = { old_path: 'src/old.ts', new_path: 'src/new.ts', new_file: false, deleted_file: false, renamed_file: true, diff: '@@ -1 +1 @@\n-a\n+b\n' };
const VERSION = { id: 12, head_commit_sha: HEAD, base_commit_sha: BASE, start_commit_sha: START, state: 'collected', diffs: [ENTRY, RENAMED] };
// GitLab lists the versions newest first
const VERSIONS = [{ id: 12, head_commit_sha: HEAD, base_commit_sha: BASE, start_commit_sha: START }, { id: 11, head_commit_sha: 'd'.repeat(40), base_commit_sha: BASE, start_commit_sha: START }];
const READS: Record<string, unknown> = { [`GET ${MR}/versions`]: VERSIONS, [`GET ${MR}/versions/12?unidiff=true`]: VERSION };
const REFS = { id: 12, base: BASE, start: START, head: HEAD };
const FILES = parseDiff(diffOfVersion(VERSION).diff);
const SHAS = { base_sha: BASE, start_sha: START, head_sha: HEAD, position_type: 'text', old_path: 'src/app.ts', new_path: 'src/app.ts' };
const anchor = (side: LineAnchor['side'], start: number, end = start): LineAnchor => ({ path: 'src/app.ts', side, start, end });
const refusedWith = (reason: MrRefusalReason) => (err: unknown): boolean => err instanceof MrReviewRefused && err.reason === reason;

test('mrPosition places an added, a removed and a context line on the newest version: the end line on its side, both sides for a context line (#1060)', () => {
  assert.deepEqual(mrPosition(REFS, FILES, anchor('new', 3)), { ...SHAS, new_line: 3 });
  assert.deepEqual(mrPosition(REFS, FILES, anchor('old', 2)), { ...SHAS, old_line: 2 });
  assert.deepEqual(mrPosition(REFS, FILES, anchor('new', 4)), { ...SHAS, old_line: 3, new_line: 4 });
  assert.deepEqual(mrPosition(REFS, FILES, anchor('old', 3)), { ...SHAS, old_line: 3, new_line: 4 });
  assert.deepEqual(mrPosition(REFS, FILES, { path: 'src/new.ts', side: 'new', start: 1, end: 1 }), { ...SHAS, old_path: 'src/old.ts', new_path: 'src/new.ts', new_line: 1 });
});

test('a range carries line_range with GitLab\'s line codes, from the running old and new counters (#1060)', () => {
  assert.deepEqual(mrPosition(REFS, FILES, anchor('new', 2, 4)), {
    ...SHAS, old_line: 3, new_line: 4,
    line_range: {
      start: { line_code: `${PATH_SHA}_3_2`, type: 'new', old_line: null, new_line: 2 },
      end: { line_code: `${PATH_SHA}_3_4`, type: null, old_line: 3, new_line: 4 },
    },
  });
  assert.deepEqual(mrPosition(REFS, FILES, anchor('old', 1, 2)), {
    ...SHAS, old_line: 2,
    line_range: {
      start: { line_code: `${PATH_SHA}_1_1`, type: null, old_line: 1, new_line: 1 },
      end: { line_code: `${PATH_SHA}_2_2`, type: 'old', old_line: 2, new_line: null },
    },
  });
});

test('an anchor whose path or lines the version\'s diff does not have has no position (#1060)', () => {
  assert.equal(mrPosition(REFS, FILES, anchor('new', 9)), undefined);
  assert.equal(mrPosition(REFS, FILES, anchor('old', 5)), undefined);
  assert.equal(mrPosition(REFS, FILES, anchor('new', 4, 9)), undefined);
  assert.equal(mrPosition(REFS, FILES, { ...anchor('new', 1), path: 'src/gone.ts' }), undefined);
});

test('postLineComment opens a diff discussion at the position on the newest version (#1060)', async () => {
  const { api, calls } = fakeGitlabApi({ ...READS, [`POST ${MR}/discussions`]: { id: 'e'.repeat(40) } });
  await postLineComment(api, PROJECT, 7, GUARD, HEAD, anchor('new', 2, 3), 'why?');
  assert.deepEqual(calls, [
    { method: 'GET', path: `${MR}/versions` },
    { method: 'GET', path: `${MR}/versions/12?unidiff=true` },
    {
      method: 'POST', path: `${MR}/discussions`,
      body: {
        body: 'why?',
        position: {
          ...SHAS, new_line: 3,
          line_range: {
            start: { line_code: `${PATH_SHA}_3_2`, type: 'new', old_line: null, new_line: 2 },
            end: { line_code: `${PATH_SHA}_3_3`, type: 'new', old_line: null, new_line: 3 },
          },
        },
      },
    },
  ]);
});

test('a line comment is the stale refusal with nothing written: the page\'s head is not the MR\'s, the newest version is behind it, or its line left the diff; no answer is GitlabUnreachable (#1060)', async () => {
  const other = 'e'.repeat(40);
  const { api, calls } = fakeGitlabApi(READS);
  await assert.rejects(postLineComment(api, PROJECT, 7, GUARD, other, anchor('new', 3), 'x'), refusedWith('stale'));
  await assert.rejects(postLineComment(api, PROJECT, 7, { ...GUARD, sha: other }, other, anchor('new', 3), 'x'), refusedWith('stale'));
  await assert.rejects(postLineComment(api, PROJECT, 7, GUARD, HEAD, anchor('new', 9), 'x'), refusedWith('stale'));
  assert.equal(calls.some((call) => call.method !== 'GET'), false, 'nothing written');
  await assert.rejects(postLineComment(fakeGitlabApi({ [`GET ${MR}/versions`]: [] }).api, PROJECT, 7, GUARD, HEAD, anchor('new', 3), 'x'), /no diff version/);
  await assert.rejects(postLineComment(fakeGitlabApi({ [`GET ${MR}/versions`]: new TypeError('fetch failed') }).api, PROJECT, 7, GUARD, HEAD, anchor('new', 3), 'x'), GitlabUnreachable);
});

const DRAFTS: PrDraft[] = [
  { id: 'd1', anchor: { ...anchor('new', 3), excerpt: ['extra'] }, text: 'first' },
  { id: 'd2', anchor: { ...anchor('old', 2), excerpt: ['two'] }, text: 'second' },
];
const NOTE_IDS: Record<string, number> = { first: 31, second: 32 };
const draftNote = (body: unknown): unknown => ({ id: NOTE_IDS[(body as { note: string }).note] });
// The account is ana; the MR is bia's (GUARD)
const SEND: Record<string, unknown> = {
  ...READS, 'GET user': { username: 'ana' }, [`GET ${MR}/draft_notes`]: [], [`POST ${MR}/draft_notes`]: draftNote,
  [`POST ${MR}/approve`]: { id: 7 }, [`POST ${MR}/unapprove`]: { id: 7 }, [`POST ${MR}/draft_notes/bulk_publish`]: {},
  [`DELETE ${MR}/draft_notes/31`]: {}, [`DELETE ${MR}/draft_notes/32`]: {},
  [`GET ${MR}/reviewers`]: [{ user: { username: 'ana' }, state: 'requested_changes' }],
};
const ask = (event: 'comment' | 'approve' | 'request_changes', body = '') => ({ head: HEAD, event, body });
const writes = (calls: GitlabCall[]): GitlabCall[] => calls.filter((call) => call.method !== 'GET');
const FIRST = { method: 'POST', path: `${MR}/draft_notes`, body: { note: 'first', position: { ...SHAS, new_line: 3 } } };
const SECOND = { method: 'POST', path: `${MR}/draft_notes`, body: { note: 'second', position: { ...SHAS, old_line: 2 } } };
const DELETED = [{ method: 'DELETE', path: `${MR}/draft_notes/31` }, { method: 'DELETE', path: `${MR}/draft_notes/32` }];

test('a comment review reads the version and the pending drafts, creates each draft note in order, then publishes them with the summary (#1060)', async () => {
  const { api, calls } = fakeGitlabApi(SEND);
  assert.deepEqual(await sendMrReview(api, PROJECT, 7, GUARD, ask('comment', 'overall'), DRAFTS, assert.fail), { downgraded: false });
  assert.deepEqual(calls, [
    { method: 'GET', path: `${MR}/versions` },
    { method: 'GET', path: `${MR}/draft_notes` },
    { method: 'GET', path: `${MR}/versions/12?unidiff=true` },
    FIRST, SECOND,
    { method: 'POST', path: `${MR}/draft_notes/bulk_publish`, body: { note: 'overall' } },
  ]);
  const summary = fakeGitlabApi(SEND);
  await sendMrReview(summary.api, PROJECT, 7, GUARD, ask('comment', 'overall'), [], assert.fail);
  assert.deepEqual(writes(summary.calls), [{ method: 'POST', path: `${MR}/draft_notes/bulk_publish`, body: { note: 'overall' } }]);
});

test('an approval reads the account, approves at the head before publishing; with no draft and no summary it only approves (#1060)', async () => {
  const { api, calls } = fakeGitlabApi(SEND);
  await sendMrReview(api, PROJECT, 7, GUARD, ask('approve', 'ship it'), DRAFTS.slice(0, 1), assert.fail);
  assert.ok(calls.some((call) => call.path === 'user'));
  assert.deepEqual(writes(calls), [FIRST, { method: 'POST', path: `${MR}/approve`, body: { sha: HEAD } }, { method: 'POST', path: `${MR}/draft_notes/bulk_publish`, body: { note: 'ship it' } }]);
  const bare = fakeGitlabApi(SEND);
  await sendMrReview(bare.api, PROJECT, 7, GUARD, ask('approve'), [], assert.fail);
  assert.deepEqual(writes(bare.calls), [{ method: 'POST', path: `${MR}/approve`, body: { sha: HEAD } }]);
  assert.equal(bare.calls.some((call) => call.path.includes('/versions/12')), false, 'no draft, no diff read');
});

test('a change request publishes with reviewer_state and reads the reviewers: GitLab recording reviewed is downgraded; an unread list is logged, not a failure (#1060)', async () => {
  const { api, calls } = fakeGitlabApi(SEND);
  assert.deepEqual(await sendMrReview(api, PROJECT, 7, GUARD, ask('request_changes'), [], assert.fail), { downgraded: false });
  assert.deepEqual(writes(calls), [{ method: 'POST', path: `${MR}/draft_notes/bulk_publish`, body: { reviewer_state: 'requested_changes' } }]);
  assert.equal(calls.at(-1)?.path, `${MR}/reviewers`);
  const reviewers = [{ user: { username: 'ana' }, state: 'reviewed' }, { user: { username: 'bia' }, state: 'requested_changes' }];
  const reviewed = fakeGitlabApi({ ...SEND, [`GET ${MR}/reviewers`]: reviewers });
  assert.deepEqual(await sendMrReview(reviewed.api, PROJECT, 7, GUARD, ask('request_changes', 'fix it'), DRAFTS, assert.fail), { downgraded: true });
  assert.deepEqual(writes(reviewed.calls).at(-1), { method: 'POST', path: `${MR}/draft_notes/bulk_publish`, body: { note: 'fix it', reviewer_state: 'requested_changes' } });
  const warnings: string[] = [];
  const unread = fakeGitlabApi({ ...SEND, [`GET ${MR}/reviewers`]: new GitlabHttpError(500) });
  assert.deepEqual(await sendMrReview(unread.api, PROJECT, 7, GUARD, ask('request_changes'), [], (line) => warnings.push(line)), { downgraded: false });
  assert.deepEqual(warnings, ['the review was published but its reviewers could not be read: gitlab api: HTTP 500']);
});

test('a reviewers answer that is not a list is logged and taken as an unread list: no downgrade (#1060)', async () => {
  const warnings: string[] = [];
  const odd = fakeGitlabApi({ ...SEND, [`GET ${MR}/reviewers`]: { message: 'not a list' } });
  assert.deepEqual(await sendMrReview(odd.api, PROJECT, 7, GUARD, ask('request_changes'), [], (line) => warnings.push(line)), { downgraded: false });
  assert.deepEqual(warnings, ['the review was published but its reviewers answer is not a list']);
});

test('one\'s own MR, a head that moved, a draft off the diff and pending drafts on GitLab are refused before anything is written (#1060)', async () => {
  const own = fakeGitlabApi(SEND);
  for (const event of ['approve', 'request_changes'] as const) {
    await assert.rejects(sendMrReview(own.api, PROJECT, 7, { ...GUARD, author: 'ana' }, ask(event), DRAFTS, assert.fail), refusedWith('own'), event);
  }
  const pending = fakeGitlabApi({ ...SEND, [`GET ${MR}/draft_notes`]: [{ id: 5, note: 'left on GitLab' }] });
  await assert.rejects(sendMrReview(pending.api, PROJECT, 7, GUARD, ask('comment', 'x'), DRAFTS, assert.fail), refusedWith('pending'));
  const moved = fakeGitlabApi(SEND);
  await assert.rejects(sendMrReview(moved.api, PROJECT, 7, { ...GUARD, sha: 'e'.repeat(40) }, ask('comment', 'x'), DRAFTS, assert.fail), refusedWith('stale'));
  const off = fakeGitlabApi(SEND);
  const offDiff: PrDraft = { id: 'd9', anchor: { ...anchor('new', 9), excerpt: ['x'] }, text: 'x' };
  await assert.rejects(sendMrReview(off.api, PROJECT, 7, GUARD, ask('comment'), [DRAFTS[0], offDiff], assert.fail), refusedWith('stale'));
  for (const { calls } of [own, pending, moved, off]) assert.deepEqual(writes(calls), []);
  const ownComment = fakeGitlabApi(SEND);
  await sendMrReview(ownComment.api, PROJECT, 7, { ...GUARD, author: 'ana' }, ask('comment', 'x'), [], assert.fail);
  assert.equal(ownComment.calls.some((call) => call.path === 'user'), false, 'a comment on one\'s own MR is no refusal, and reads no account');
});

test('a refused draft deletes the ones created before and names itself; a refused approval or publish deletes every draft note and withdraws the approval (#1060)', async () => {
  const refuseSecond = (body: unknown): unknown => ((body as { note: string }).note === 'second' ? new GitlabHttpError(400, 'note is invalid') : draftNote(body));
  const second = fakeGitlabApi({ ...SEND, [`POST ${MR}/draft_notes`]: refuseSecond });
  await assert.rejects(sendMrReview(second.api, PROJECT, 7, GUARD, ask('comment', 'x'), DRAFTS, assert.fail), { message: 'gitlab api: HTTP 400: note is invalid (rascunho em src/app.ts:2)' });
  assert.deepEqual(writes(second.calls), [FIRST, SECOND, DELETED[0]], 'nothing published');
  const approval = fakeGitlabApi({ ...SEND, [`POST ${MR}/approve`]: new GitlabHttpError(403, '403 Forbidden') });
  await assert.rejects(sendMrReview(approval.api, PROJECT, 7, GUARD, ask('approve'), DRAFTS, assert.fail), { message: 'gitlab api: HTTP 403: 403 Forbidden' });
  assert.deepEqual(writes(approval.calls).slice(-2), DELETED);
  const pushed = fakeGitlabApi({ ...SEND, [`POST ${MR}/approve`]: new GitlabHttpError(409) });
  await assert.rejects(sendMrReview(pushed.api, PROJECT, 7, GUARD, ask('approve'), DRAFTS, assert.fail), refusedWith('stale'), 'GitLab\'s own head guard');
  const publish = fakeGitlabApi({ ...SEND, [`POST ${MR}/draft_notes/bulk_publish`]: new GitlabHttpError(400, 'reviewer_state is invalid') });
  await assert.rejects(sendMrReview(publish.api, PROJECT, 7, GUARD, ask('approve', 'x'), DRAFTS, assert.fail), { message: 'gitlab api: HTTP 400: reviewer_state is invalid' });
  assert.deepEqual(writes(publish.calls).slice(-3), [...DELETED, { method: 'POST', path: `${MR}/unapprove` }]);
});

test('a delete that fails is logged and the rollback goes on; a fetch with no answer is GitlabUnreachable (#1060)', async () => {
  const warnings: string[] = [];
  const stuck = fakeGitlabApi({ ...SEND, [`POST ${MR}/draft_notes/bulk_publish`]: new GitlabHttpError(500), [`DELETE ${MR}/draft_notes/31`]: new GitlabHttpError(500) });
  await assert.rejects(sendMrReview(stuck.api, PROJECT, 7, GUARD, ask('comment'), DRAFTS, (line) => warnings.push(line)), GitlabHttpError);
  assert.deepEqual(writes(stuck.calls).slice(-2), DELETED);
  assert.deepEqual(warnings, ['could not delete draft note 31: gitlab api: HTTP 500']);
  const offline = fakeGitlabApi({ ...SEND, [`GET ${MR}/versions`]: new TypeError('fetch failed') });
  await assert.rejects(sendMrReview(offline.api, PROJECT, 7, GUARD, ask('comment', 'x'), DRAFTS, assert.fail), GitlabUnreachable);
});
