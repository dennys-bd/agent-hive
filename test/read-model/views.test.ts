import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IssueDetails } from '../../src/read-model/rows.js';
import { issuePageOf, issuesOf, prDataOf, prsOf, summaryOf } from '../../src/read-model/views.js';
import { GL_SOURCE, issueRow, prIssueRow, REF, REPO, REPO_ROW, SOURCE, SYNCED, T1, T2, tempModel } from './fixtures.js';

// What a Project read stores beside an issue's REST columns: here only the parent matters
const DETAILS: IssueDetails = {
  url: 'https://github.com/acme/hive/issues/1', milestone: null, issueType: null, parentNumber: 7, parentTitle: 'Epic',
  subIssuesTotal: null, subIssuesCompleted: null,
};

test('the issue list and the issue page carry parent from the issues row\'s parent_number; an issue with none has no parent key (#582)', async (t) => {
  const db = await tempModel(t);
  db.upsertIssue(issueRow(1, T1, { state: 'open' }), 'sync');
  db.upsertIssue(issueRow(2, T2, { state: 'open' }), 'sync');
  assert.equal(db.setIssueDetails(SOURCE, 'I_1', T1, DETAILS, 'sync'), true, 'the Project read wrote #1\'s parent');
  const { issues } = issuesOf(db, SOURCE, REPO, 'open');
  assert.deepEqual(issues.map((i) => [i.number, i.parent]), [[2, undefined], [1, 7]]);
  assert.equal('parent' in issues[0], false);
  assert.equal(issuePageOf(db, SOURCE, REPO, 1)?.parent, 7);
  const page2 = issuePageOf(db, SOURCE, REPO, 2);
  assert.ok(page2 !== undefined && !('parent' in page2));
});

test('a ref\'s summary reads the rows of the source it is given, a GitLab ref\'s under its host\'s link; with no source it is the fallback and never a row (#1045, #1055)', async (t) => {
  const db = await tempModel(t);
  db.setRepo(REPO_ROW);
  db.upsertIssue(issueRow(1, T1, { state: 'open' }), 'sync');
  db.setScope(SOURCE, REPO, 'repo', { cursor: null, etag: null, syncedAt: SYNCED });
  const github = summaryOf(db, SOURCE, REF);
  assert.deepEqual([github.host, github.url, github.openIssues, github.canPush, github.issuesEnabled, github.syncedAt], ['github.com', 'https://github.com/acme/hive', 1, true, true, SYNCED]);
  const lab = { host: 'gitlab.com', repository: REPO, workspace: 'lab' };
  const fallback = { host: 'gitlab.com', repository: REPO, url: 'https://gitlab.com/acme/hive', workspace: 'lab', openPrs: 0, openIssues: 0, closedIssues: 0, canPush: false, issuesEnabled: false, syncedAt: null };
  assert.deepEqual(summaryOf(db, undefined, lab), fallback);
  assert.deepEqual(summaryOf(db, undefined, REF), { ...fallback, host: 'github.com', url: 'https://github.com/acme/hive', workspace: 'hive', issuesEnabled: true }, 'no login: the fallback, never the rows');
  assert.deepEqual(summaryOf(db, GL_SOURCE, lab), fallback, 'the GitLab account has no row of that path');
  db.setRepo({ ...REPO_ROW, source: GL_SOURCE, url: 'https://gitlab.com/acme/hive', issuesEnabled: false });
  const gitlab = summaryOf(db, GL_SOURCE, lab);
  assert.deepEqual([gitlab.url, gitlab.openIssues, gitlab.canPush, gitlab.issuesEnabled, gitlab.lastActivity], ['https://gitlab.com/acme/hive', 0, true, false, T1]);
  assert.equal(summaryOf(db, SOURCE, { ...REF, repository: 'acme/new' }).url, 'https://github.com/acme/new', 'a GitHub ref with no row: its host\'s link, as before');
});

test('a PR row links on its ref\'s host: a GitLab MR\'s merge request page, a GitHub PR\'s pull (#1055)', async (t) => {
  const db = await tempModel(t);
  db.upsertIssue(prIssueRow(7, T1, { source: GL_SOURCE }), 'sync');
  db.upsertIssue(prIssueRow(7, T1), 'sync');
  const self = { host: 'git.example.com', repository: REPO, workspace: 'self' };
  assert.equal(prsOf(db, GL_SOURCE, self, 'open').rows[0]?.url, 'https://git.example.com/acme/hive/-/merge_requests/7');
  assert.equal(prsOf(db, SOURCE, REF, 'open').rows[0]?.url, 'https://github.com/acme/hive/pull/7');
});

test('a PR page links on its ref\'s host: a GitLab MR\'s merge request page, a GitHub PR\'s pull (#1056)', async (t) => {
  const db = await tempModel(t);
  db.upsertIssue(prIssueRow(7, T1, { source: GL_SOURCE }), 'sync');
  const page = db.prPage(GL_SOURCE, REPO, 7);
  assert.ok(page !== undefined);
  assert.equal(prDataOf(page, 'ana', 'git.example.com').url, 'https://git.example.com/acme/hive/-/merge_requests/7');
  assert.equal(prDataOf(page, 'ana', 'github.com').url, 'https://github.com/acme/hive/pull/7');
});
