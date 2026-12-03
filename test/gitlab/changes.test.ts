import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DiffTooLarge, parseDiff } from '../../src/diff.js';
import { GitlabHttpError } from '../../src/gitlab/api.js';
import { diffOfVersion, GitlabUnreachable, readMrChanges, revalidateMrChanges } from '../../src/gitlab/changes.js';
import { fakeGitlabApi } from '../fake-gitlab.js';

const HEAD = 'a'.repeat(40);
const NEWER = 'c'.repeat(40);
const PROJECT = 'acme/platform/app';
const MR = 'projects/acme%2Fplatform%2Fapp/merge_requests/7';
const VERSIONS = `${MR}/versions`;
const VERSION = `${MR}/versions/12?unidiff=true`;
const DISCUSSIONS = `${MR}/discussions?per_page=100`;
const MR_READ = `${MR}?include_diverged_commits_count=true`;
const entry = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  old_path: 'a.txt', new_path: 'a.txt', a_mode: '100644', b_mode: '100644', new_file: false, renamed_file: false, deleted_file: false,
  diff: '@@ -1 +1 @@\n-one\n+two\n', ...extra,
});
const version = (diffs: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 12, head_commit_sha: HEAD, state: 'collected', diffs, ...extra });
const ANSWERS: Record<string, unknown> = {
  [`GET ${VERSIONS}`]: [{ id: 12 }, { id: 11 }],
  [`GET ${VERSION}`]: version([entry()]),
  [`GET ${DISCUSSIONS}`]: [{ id: 'd1', notes: [] }],
  [`GET ${MR_READ}`]: { sha: HEAD, diverged_commits_count: 3 },
};

test('diffOfVersion writes each entry as git\'s file section: added, deleted, renamed (a path with a space), modified, collapsed and too large (#1058)', () => {
  const { head, diff } = diffOfVersion(version([
    entry(),
    entry({ old_path: 'new.txt', new_path: 'new.txt', a_mode: '0', new_file: true, diff: '@@ -0,0 +1 @@\n+hi\n' }),
    entry({ old_path: 'gone.txt', new_path: 'gone.txt', b_mode: '0', deleted_file: true, diff: '@@ -1 +0,0 @@\n-bye\n' }),
    entry({ old_path: 'old name.txt', new_path: 'new name.txt', renamed_file: true, diff: '' }),
    entry({ old_path: 'big.txt', new_path: 'big.txt', collapsed: true, diff: '' }),
    entry({ old_path: 'huge.txt', new_path: 'huge.txt', too_large: true }),
  ]));
  assert.equal(head, HEAD);
  assert.deepEqual(parseDiff(diff).map((f) => [f.path, f.oldPath ?? null, f.status, f.hunks.map((h) => h.lines.length)]), [
    ['a.txt', null, 'modified', [2]],
    ['new.txt', null, 'added', [1]],
    ['gone.txt', null, 'deleted', [1]],
    ['new name.txt', 'old name.txt', 'renamed', []],
    ['big.txt', null, 'modified', []],
    ['huge.txt', null, 'modified', []],
  ]);
  assert.ok(diff.startsWith('diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\ndiff --git a/new.txt b/new.txt\n'), diff);
  assert.ok(diff.includes('diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n'), diff);
  assert.ok(diff.includes('diff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n'), diff);
});

test('diffOfVersion keeps a text that already opens with the --- / +++ pair (unidiff) and ends it with a newline (#1058)', () => {
  const { diff } = diffOfVersion(version([entry({ diff: '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two' })]));
  assert.equal(diff, 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n');
});

test('diffOfVersion: overflow is DiffTooLarge, without_files has no files, any other state or no head throws (#1058)', () => {
  assert.throws(() => diffOfVersion(version([], { state: 'overflow' })), DiffTooLarge);
  assert.deepEqual(diffOfVersion(version([], { state: 'without_files' })), { head: HEAD, diff: '' });
  assert.throws(() => diffOfVersion(version([], { state: 'timeout' })), /a diff version in a state the Hive does not read/);
  assert.throws(() => diffOfVersion(version([], { head_commit_sha: null })), /head_commit_sha/);
});

test('readMrChanges reads the newest version, then the discussions, then the MR, each path project-encoded (#1058)', async () => {
  const { api, calls } = fakeGitlabApi(ANSWERS);
  const read = await readMrChanges(api, PROJECT, 7);
  assert.deepEqual(calls.map((c) => c.path), [VERSIONS, VERSION, DISCUSSIONS, MR_READ]);
  assert.deepEqual([read.head, read.threadsHead, read.discussions, read.behindBy], [HEAD, HEAD, [{ id: 'd1', notes: [] }], 3]);
  assert.equal(parseDiff(read.diff).length, 1);
  const none = fakeGitlabApi({ ...ANSWERS, [`GET ${VERSIONS}`]: [] });
  await assert.rejects(readMrChanges(none.api, PROJECT, 7), /no diff version/);
  const even = fakeGitlabApi({ ...ANSWERS, [`GET ${MR_READ}`]: { sha: HEAD, diverged_commits_count: null } });
  assert.equal('behindBy' in (await readMrChanges(even.api, PROJECT, 7)), false);
});

test('revalidateMrChanges reads no version while the MR\'s head is the row\'s, and the newest one when it moved (#1058)', async () => {
  const held = fakeGitlabApi(ANSWERS);
  const kept = await revalidateMrChanges(held.api, PROJECT, 7, HEAD);
  assert.deepEqual(held.calls.map((c) => c.path), [DISCUSSIONS, MR_READ]);
  assert.deepEqual(kept, { threadsHead: HEAD, discussions: [{ id: 'd1', notes: [] }], behindBy: 3 });
  const moved = fakeGitlabApi(ANSWERS);
  const read = await revalidateMrChanges(moved.api, PROJECT, 7, NEWER);
  assert.deepEqual(moved.calls.map((c) => c.path), [DISCUSSIONS, MR_READ, VERSIONS, VERSION]);
  assert.equal(read.version?.head, HEAD);
});

test('a read GitLab never answered (a network error, the timeout) is GitlabUnreachable; GitLab\'s own refusal stays a GitlabHttpError (#1058)', async () => {
  for (const failure of [new TypeError('fetch failed'), new DOMException('timed out', 'TimeoutError')]) {
    const { api } = fakeGitlabApi({ ...ANSWERS, [`GET ${DISCUSSIONS}`]: failure });
    await assert.rejects(readMrChanges(api, PROJECT, 7), GitlabUnreachable);
  }
  const { api } = fakeGitlabApi({ ...ANSWERS, [`GET ${VERSIONS}`]: new GitlabHttpError(404) });
  await assert.rejects(readMrChanges(api, PROJECT, 7), (err: unknown) => err instanceof GitlabHttpError && err.status === 404);
});

test('diffOfVersion refuses a path with a line break and reads a mode that is not six digits as the default: neither forges a header line (#1058)', () => {
  assert.throws(() => diffOfVersion(version([entry({ new_path: 'x\ndiff --git a/evil b/evil' })])), /new_path holds a line break/);
  const { diff } = diffOfVersion(version([entry({ new_file: true, b_mode: '100644\nrename to ../x' })]));
  assert.ok(diff.includes('new file mode 100644\n--- /dev/null'), diff);
  assert.equal(parseDiff(diff).length, 1);
});

test('diffOfVersion: every overflow state is DiffTooLarge, empty has no files, another state throws without GitLab\'s text (#1058)', () => {
  assert.throws(() => diffOfVersion(version([], { state: 'overflow_diff_files_limit' })), DiffTooLarge);
  assert.deepEqual(diffOfVersion(version([], { state: 'empty' })), { head: HEAD, diff: '' });
  assert.throws(() => diffOfVersion(version([], { state: 'timed_out <b>' })), (err: unknown) => err instanceof Error && !err.message.includes('timed_out'));
});
