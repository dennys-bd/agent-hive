import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffOfVersion, GitlabUnreachable } from '../../src/gitlab/changes.js';
import { mrPosition, type MrRefusalReason, MrReviewRefused, postLineComment } from '../../src/gitlab/pr-review.js';
import type { MrGuard } from '../../src/gitlab/pr-writes.js';
import { parseDiff } from '../../src/diff.js';
import type { LineAnchor } from '../../src/types.js';
import { fakeGitlabApi } from '../fake-gitlab.js';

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
