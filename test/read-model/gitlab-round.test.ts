import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GitlabReadAccess } from '../../src/read-model/access.js';
import type { ReadModel, SyncKind } from '../../src/read-model/db.js';
import { GITLAB_MR_IDS_QUERY, GITLAB_MR_QUERY } from '../../src/read-model/gitlab-normalize.js';
import { gitlabRoundOf, syncGitlabRepository, type GitlabSync } from '../../src/read-model/gitlab-round.js';
import { RECONCILE_EVERY_MS } from '../../src/read-model/reconcile.js';
import { PartialSyncError } from '../../src/read-model/sync.js';
import type { RepoRef } from '../../src/repos/repositories.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import { fakeGitlab, type GitlabCall, GL_HOST, GL_REF, GL_REPO, GL_SOURCE, mrId, mrIdsPage, mrNode, mrPage, NOW, SYNCED, T1, T2, T3, tempModel } from './fixtures.js';

const quiet = { debug: (): void => undefined, error: (): void => undefined };
const OTHER_REF: RepoRef = { host: GL_HOST, repository: 'acme/other', workspace: 'lab' };
const RETRY_AT = '2026-10-12T13:00:00.000Z';

function syncOn(db: ReadModel, answers: unknown[]): { sync: GitlabSync; calls: GitlabCall[] } {
  const { api, calls } = fakeGitlab(answers);
  return { sync: { db, api, source: GL_SOURCE, host: GL_HOST, now: NOW, isStopped: () => false, log: quiet }, calls };
}

// Which query each call was, with its variables
const asked = (calls: GitlabCall[]): [string, Record<string, unknown>][] =>
  calls.map(({ query, variables }) => [query === GITLAB_MR_QUERY ? 'mrs' : query === GITLAB_MR_IDS_QUERY ? 'ids' : '?', variables]);
const stampAgo = (msAgo: number): string => new Date(NOW().getTime() - msAgo).toISOString();

test('a first round stores the repos row and every MR of every page from no cursor, stamps the scopes, and counts as the id listing (#1055)', async (t) => {
  const db = await tempModel(t);
  const pages = [mrPage([mrNode(1, T1), mrNode(2, T2, { draft: true })], 'c1'), mrPage([mrNode(3, T3, { state: 'merged', mergedAt: T3 })])];
  const { sync, calls } = syncOn(db, pages);
  const report = await syncGitlabRepository(sync, GL_REPO);
  assert.deepEqual(report, { kinds: ['issues', 'repo', 'pulls'], requests: { 200: 2, 304: 0 } });
  assert.deepEqual(asked(calls), [
    ['mrs', { fullPath: GL_REPO, updatedAfter: null, after: null }],
    ['mrs', { fullPath: GL_REPO, updatedAfter: null, after: 'c1' }],
  ]);
  assert.deepEqual(db.repo(GL_SOURCE, GL_REPO), {
    source: GL_SOURCE, repository: GL_REPO, url: 'https://gitlab.com/acme/platform/app', canPush: true, issuesEnabled: false, forkParent: null, pushedAt: T2, methods: [],
  });
  assert.deepEqual(db.prCounts(GL_SOURCE, GL_REPO), { open: 2, merged: 1, closed: 0 });
  assert.deepEqual(db.scope(GL_SOURCE, GL_REPO, 'issues'), { cursor: T3, etag: null, syncedAt: SYNCED });
  assert.equal(db.scope(GL_SOURCE, GL_REPO, 'repo')?.syncedAt, SYNCED);
  assert.equal(db.scope(GL_SOURCE, GL_REPO, 'reconcile')?.syncedAt, SYNCED, 'no id listing after a round that read everything');
});

test('a second round asks updatedAfter the stored cursor and writes only what moved; the boundary MR read again writes nothing (#1055)', async (t) => {
  const db = await tempModel(t);
  await syncGitlabRepository(syncOn(db, [mrPage([mrNode(1, T1), mrNode(2, T2)])]).sync, GL_REPO);
  const moved = syncOn(db, [mrPage([mrNode(2, T2), mrNode(1, T3, { title: 'MR 1 renamed' })])]);
  assert.deepEqual((await syncGitlabRepository(moved.sync, GL_REPO)).kinds, ['issues', 'pulls']);
  assert.deepEqual(asked(moved.calls), [['mrs', { fullPath: GL_REPO, updatedAfter: T2, after: null }]], 'no id listing: the first round stamped it');
  assert.equal(db.issueByNode(GL_SOURCE, mrId(1))?.title, 'MR 1 renamed');
  const still = syncOn(db, [mrPage([mrNode(1, T3, { title: 'MR 1 renamed' })])]);
  assert.deepEqual((await syncGitlabRepository(still.sync, GL_REPO)).kinds, []);
  assert.deepEqual(asked(still.calls), [['mrs', { fullPath: GL_REPO, updatedAfter: T3, after: null }]]);
});

test('a failure on page 2 keeps page 1 and its cursor and reports what page 1 stored; the next round resumes after it and lists the ids (#1055)', async (t) => {
  const db = await tempModel(t);
  const failing = syncOn(db, [mrPage([mrNode(1, T1)], 'c1'), new Error('gitlab api: HTTP 502')]);
  const err = await syncGitlabRepository(failing.sync, GL_REPO).then(() => undefined, (e: unknown) => e);
  assert.ok(err instanceof PartialSyncError, String(err));
  assert.deepEqual([err.message, err.report.kinds], ['gitlab api: HTTP 502', ['issues', 'repo', 'pulls']]);
  assert.equal(db.issueByNode(GL_SOURCE, mrId(1))?.number, 1);
  assert.deepEqual(db.scope(GL_SOURCE, GL_REPO, 'issues'), { cursor: T1, etag: null, syncedAt: null }, 'the cursor moved; the listing never ended');
  assert.equal(db.scope(GL_SOURCE, GL_REPO, 'reconcile'), undefined);
  const resumed = syncOn(db, [mrPage([mrNode(1, T1), mrNode(2, T2)]), mrIdsPage([mrId(1), mrId(2)])]);
  await syncGitlabRepository(resumed.sync, GL_REPO);
  assert.deepEqual(asked(resumed.calls), [['mrs', { fullPath: GL_REPO, updatedAfter: T1, after: null }], ['ids', { fullPath: GL_REPO, after: null }]], 'a round cut short is no listing');
});

test('the id listing, once due, deletes an MR GitLab no longer has with its pulls row; a listing that fails deletes nothing and stays due (#1055)', async (t) => {
  const db = await tempModel(t);
  await syncGitlabRepository(syncOn(db, [mrPage([mrNode(1, T1), mrNode(2, T2)])]).sync, GL_REPO);
  const old = stampAgo(RECONCILE_EVERY_MS + 1000);
  db.setScope(GL_SOURCE, GL_REPO, 'reconcile', { cursor: null, etag: null, syncedAt: old });
  const failed = syncOn(db, [mrPage([]), mrIdsPage([mrId(1)], 'c1'), new Error('gitlab api: HTTP 502')]);
  await assert.rejects(syncGitlabRepository(failed.sync, GL_REPO), /HTTP 502/);
  assert.deepEqual(db.nodeIds(GL_SOURCE, GL_REPO, 'issues').sort(), [mrId(1), mrId(2)], 'a listing cut short deletes nothing');
  assert.equal(db.scope(GL_SOURCE, GL_REPO, 'reconcile')?.syncedAt, old);
  const listing = syncOn(db, [mrPage([]), mrIdsPage([mrId(1)])]);
  assert.deepEqual((await syncGitlabRepository(listing.sync, GL_REPO)).kinds, ['issues']);
  assert.deepEqual(asked(listing.calls), [['mrs', { fullPath: GL_REPO, updatedAfter: T2, after: null }], ['ids', { fullPath: GL_REPO, after: null }]]);
  assert.deepEqual(db.nodeIds(GL_SOURCE, GL_REPO, 'issues'), [mrId(1)]);
  assert.equal(db.pullAt(GL_SOURCE, GL_REPO, 2), undefined);
  assert.deepEqual(db.prCounts(GL_SOURCE, GL_REPO), { open: 1, merged: 0, closed: 0 });
  assert.equal(db.scope(GL_SOURCE, GL_REPO, 'reconcile')?.syncedAt, SYNCED);
});

test('the round notifies a repository only when it stored something, and a rate limit ends its host\'s round for the tick (#1055)', async (t) => {
  const db = await tempModel(t);
  const notified: [string, SyncKind[]][] = [];
  const debug: string[] = [];
  const { api, calls } = fakeGitlab([mrPage([mrNode(1, T1)]), mrPage([mrNode(1, T1)]), new SourceRateLimitError(RETRY_AT)]);
  const round = gitlabRoundOf({
    db, now: NOW, isStopped: () => false, access: async () => ({ source: GL_SOURCE, api }),
    notify: (repository, kinds) => { notified.push([repository, kinds]); },
    log: { ...quiet, debug: (message: string): void => { debug.push(message); } },
  });
  await round([GL_REF]);
  await round([GL_REF]);
  assert.deepEqual(notified, [[GL_REPO, ['issues', 'repo', 'pulls']]], 'the quiet second round names nothing');
  await round([OTHER_REF, GL_REF]);
  assert.equal(calls.length, 3, `${GL_REPO} waits with its host`);
  assert.ok(debug.includes(`read model: the GitLab round of gitlab.com waits for its rate limit until ${RETRY_AT}`), debug.join('\n'));
});

test('a host with no account makes no call and is logged once until it has one; a repository that fails is logged with its host and the next still runs (#1055)', async (t) => {
  const db = await tempModel(t);
  const debug: string[] = [];
  const errors: string[] = [];
  const { api, calls } = fakeGitlab([new Error('gitlab api: HTTP 502'), mrPage([mrNode(1, T1)])]);
  let account: GitlabReadAccess | undefined;
  const round = gitlabRoundOf({
    db, now: NOW, isStopped: () => false, access: async () => account, notify: () => undefined,
    log: { debug: (message: string): void => { debug.push(message); }, error: (message: string): void => { errors.push(message); } },
  });
  await round([GL_REF]);
  await round([GL_REF]);
  const skipped = 'read model: the GitLab repositories of gitlab.com are not read: no GitLab account for gitlab.com';
  assert.deepEqual([debug.filter((line) => line === skipped).length, calls.length], [1, 0]);
  account = { source: GL_SOURCE, api };
  await round([OTHER_REF, GL_REF]);
  assert.deepEqual(errors, ['read model: the GitLab round of gitlab.com/acme/other failed: gitlab api: HTTP 502']);
  assert.equal(db.issueByNode(GL_SOURCE, mrId(1))?.repository, GL_REPO, 'the next repository of the host ran');
});

test('a round keeps the merge methods the PR page stored on the repos row (#1056)', async (t) => {
  const db = await tempModel(t);
  await syncGitlabRepository(syncOn(db, [mrPage([mrNode(1, T1)])]).sync, GL_REPO);
  const repo = db.repo(GL_SOURCE, GL_REPO);
  assert.ok(repo !== undefined);
  db.setRepo({ ...repo, methods: ['rebase', 'squash'] });
  const report = await syncGitlabRepository(syncOn(db, [mrPage([mrNode(1, T1)])]).sync, GL_REPO);
  assert.deepEqual(report.kinds, [], 'the round carries the stored methods forward: an identical row writes nothing');
  assert.deepEqual(db.repo(GL_SOURCE, GL_REPO)?.methods, ['rebase', 'squash']);
});
