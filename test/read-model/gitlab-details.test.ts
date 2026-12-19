import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  approvalFixesOf, closesOf, commentsOf, GITLAB_MR_NOTES_QUERY, GITLAB_MR_PAGE_QUERY, methodsOf, mrNotesPageOf, type MrNote, mrPageRowsOf, noteReviewsOf,
  refetchGitlabPage, refetchGitlabPr,
} from '../../src/read-model/gitlab-details.js';
import type { ReadModel, SyncKind } from '../../src/read-model/db.js';
import type { GitlabRoundDeps, GitlabSync } from '../../src/read-model/gitlab-round.js';
import type { PullKey, ReviewRow } from '../../src/read-model/rows.js';
import { approvalsOf, prDataOf } from '../../src/read-model/views.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import type { MergeMethod } from '../../src/types.js';
import { job, mrCi, pipeline } from '../fixtures/gitlab-ci.js';
import {
  closesPath, fakeGitlab, type GitlabCiAnswers, GL_HOST, GL_PROJECT_PATH, GL_REPO, GL_SETTINGS, GL_SOURCE, mrDetailNode, mrId, mrNotesAnswer, mrPageAnswer, noteId, noteNode, notesOf, NOW,
  T1, T2, T3, tempModel,
} from './fixtures.js';

const KEY: PullKey = { source: GL_SOURCE, nodeId: mrId(7), repository: GL_REPO, number: 7 };
const MR_URL = 'https://gitlab.com/acme/platform/app/-/merge_requests/7';
const read = (mr: unknown): ReturnType<typeof mrPageRowsOf> => mrPageRowsOf(GL_HOST, GL_SOURCE, GL_REPO, mrPageAnswer(mr));
const APPROVED = { system: true, body: 'approved this merge request' };

function notesFrom(nodes: unknown[]): MrNote[] {
  const answer = read(mrDetailNode(7, T2, { notes: notesOf(nodes) }));
  assert.ok(typeof answer === 'object', String(answer));
  return answer.notes;
}

test('the page query asks the spec\'s fields: the list fields with the reviewers\' usernames, the line totals, the branches, the owners and 100 notes (#1056)', () => {
  for (const field of ['reviewers { nodes { username', 'diffStatsSummary { additions deletions }', 'commitCount', 'sourceBranch targetBranch',
    'sourceProject { namespace { fullPath } }', 'targetProject { namespace { fullPath } }', 'notes(first: 100, after: $after)', 'position { __typename }']) {
    assert.ok(GITLAB_MR_PAGE_QUERY.includes(field), field);
  }
  assert.ok(GITLAB_MR_NOTES_QUERY.includes('notes(first: 100, after: $after)'));
});

test('an MR page answers its list rows, the page fields, the approvers, the notes and the next notes cursor (#1056)', () => {
  const answer = read(mrDetailNode(7, T2, {
    reviewers: { nodes: [{ username: 'bob', mergeRequestInteraction: null }] }, approvedBy: { nodes: [{ username: 'caio' }] },
    notes: notesOf([noteNode(1), noteNode(2, { ...APPROVED, author: { username: 'caio' }, position: { __typename: 'DiffPosition' } })], 'n1'),
  }));
  assert.ok(typeof answer === 'object', String(answer));
  assert.deepEqual(answer.mr.key, KEY);
  assert.deepEqual(answer.page, {
    headRef: 'feature', baseRef: 'main', headOwner: 'bob', baseOwner: 'acme/platform', commits: 3, additions: 10, deletions: 4, requested: [{ reviewer: 'bob', team: false }],
  });
  assert.deepEqual(answer.approvedBy, ['caio']);
  assert.deepEqual(answer.notes, [
    { id: noteId(1), body: 'note 1', system: false, createdAt: T1, updatedAt: T1, author: 'bob', isDiff: false },
    { id: noteId(2), body: 'approved this merge request', system: true, createdAt: T1, updatedAt: T1, author: 'caio', isDiff: true },
  ]);
  assert.equal(answer.notesNext, 'n1');
  assert.deepEqual([answer.repo.url, answer.repo.canPush, answer.repo.methods], ['https://gitlab.com/acme/platform/app', true, []]);
  assert.deepEqual(mrNotesPageOf(GL_REPO, mrNotesAnswer([noteNode(3)])), { notes: [{ id: noteId(3), body: 'note 3', system: false, createdAt: T1, updatedAt: T1, author: 'bob', isDiff: false }] });
});

test('a deleted fork, no diff stats and no commit count read as an empty owner and zeros; a null MR is gone, an unknown state unknown, a null project throws (#1056)', () => {
  const answer = read(mrDetailNode(7, T2, { sourceProject: null, diffStatsSummary: null, commitCount: null }));
  assert.ok(typeof answer === 'object', String(answer));
  assert.deepEqual([answer.page.headOwner, answer.page.commits, answer.page.additions, answer.page.deletions], ['', 0, 0, 0]);
  assert.equal(read(null), 'gone');
  assert.equal(read(mrDetailNode(7, T2, { state: 'a_state_to_come' })), 'unknown');
  assert.throws(() => mrPageRowsOf(GL_HOST, GL_SOURCE, GL_REPO, { data: { project: null } }), /no GitLab project acme\/platform\/app/);
  assert.throws(() => mrNotesPageOf(GL_REPO, { data: { project: { mergeRequest: null } } }), /mergeRequest/);
});

test('only user notes without a diff position are comments, each linked on the MR page by its note number (#1056)', () => {
  const notes = notesFrom([noteNode(1), noteNode(2, APPROVED), noteNode(3, { position: { __typename: 'DiffPosition' } }), noteNode(4, { author: null, createdAt: T2, updatedAt: T3 })]);
  const comment = { source: GL_SOURCE, issueNodeId: mrId(7), repository: GL_REPO };
  assert.deepEqual(commentsOf(KEY, MR_URL, notes), [
    { ...comment, nodeId: noteId(1), url: `${MR_URL}#note_1`, author: 'bob', body: 'note 1', createdAt: T1, updatedAt: T1 },
    { ...comment, nodeId: noteId(4), url: `${MR_URL}#note_4`, author: null, body: 'note 4', createdAt: T2, updatedAt: T3 },
  ]);
});

const review = (n: number, author: string, state: ReviewRow['state'], at: string): ReviewRow =>
  ({ source: GL_SOURCE, nodeId: noteId(n), pullNodeId: mrId(7), repository: GL_REPO, author, state, body: '', submittedAt: at });

test('the approved, unapproved and requested changes system notes are reviews with the note\'s id, author and time; any other note is none (#1056)', () => {
  const notes = notesFrom([
    noteNode(1, { ...APPROVED, author: { username: 'caio' } }),
    noteNode(2, { system: true, body: 'unapproved this merge request', author: { username: 'caio' }, createdAt: T2 }),
    noteNode(3, { system: true, body: 'requested changes', createdAt: T3 }),
    noteNode(4, { system: true, body: 'added 1 commit' }),
    noteNode(5, { body: 'approved this merge request' }),
  ]);
  assert.deepEqual(noteReviewsOf(KEY, notes), [review(1, 'caio', 'APPROVED', T1), review(2, 'caio', 'DISMISSED', T2), review(3, 'bob', 'CHANGES_REQUESTED', T3)]);
});

test('the approvals follow approvedBy: an approver with no approval note gets one, an approval reset on push a dismissal, both at the MR\'s updatedAt (#1056)', () => {
  const stored = [review(1, 'caio', 'APPROVED', T1), review(2, 'dora', 'APPROVED', T1)];
  const synthetic = (author: string, state: ReviewRow['state']): ReviewRow =>
    ({ source: GL_SOURCE, nodeId: `${mrId(7)}/${state}/${author}/${T3}`, pullNodeId: mrId(7), repository: GL_REPO, author, state, body: '', submittedAt: T3 });
  const fixes = approvalFixesOf(KEY, T3, stored, ['caio', 'bob']);
  assert.deepEqual(fixes, [synthetic('bob', 'APPROVED'), synthetic('dora', 'DISMISSED')]);
  assert.equal(approvalsOf([...stored, ...fixes]), 2, 'caio and bob, as approvedBy');
  assert.deepEqual(approvalFixesOf(KEY, T3, [...stored, ...fixes], ['caio', 'bob']), [], 'once in step, nothing more');
});

test('the merge methods are what the project allows: merge and rebase_merge merge, ff rebases, squash unless never, only squash when always (#1056)', () => {
  const cases: [string, string, MergeMethod[]][] = [
    ['merge', 'default_off', ['merge', 'squash']], ['rebase_merge', 'default_on', ['merge', 'squash']], ['ff', 'never', ['rebase']],
    ['merge', 'never', ['merge']], ['ff', 'always', ['squash']],
  ];
  for (const [method, squash, methods] of cases) assert.deepEqual(methodsOf({ merge_method: method, squash_option: squash }), methods, `${method} ${squash}`);
  assert.throws(() => methodsOf({ merge_method: 'octopus', squash_option: 'never' }), /merge_method/);
});

test('the closing issues are the entries with an iid, their repository read from references.full and their link built on the host, never web_url; an external tracker\'s entry is left out (#1056)', () => {
  const url = 'https://gitlab.com/acme/platform/app/-/issues/12';
  assert.deepEqual(closesOf('gitlab.com', [{ iid: 12, web_url: 'https://elsewhere.example/x', references: { full: 'acme/platform/app#12' } }, { id: 'JIRA-1', title: 'external' }]), [
    { repository: GL_REPO, number: 12, url },
  ]);
});

const quiet = { debug: (): void => undefined, error: (): void => undefined };
const ISSUE_URL = 'https://gitlab.com/acme/platform/app/-/issues/12';
const REST: Record<string, unknown> = {
  [GL_PROJECT_PATH]: GL_SETTINGS, [closesPath(7)]: [{ iid: 12, web_url: ISSUE_URL, references: { full: 'acme/platform/app#12' } }],
};
const RETRY_AT = '2026-10-12T13:00:00.000Z';

function syncOn(db: ReadModel, answers: unknown[], rest: Record<string, unknown> = REST, ci: GitlabCiAnswers = {}): { sync: GitlabSync; calls: { query: string; variables: Record<string, unknown> }[]; gets: string[] } {
  const { api, calls, gets } = fakeGitlab(answers, rest, ci);
  return { sync: { db, api, source: GL_SOURCE, host: GL_HOST, now: NOW, isStopped: () => false, log: quiet }, calls, gets };
}

test('a refetch stores the MR\'s rows, page fields, closes, methods, comments and note reviews, answering the kinds it wrote; the same answer again writes nothing (#1056)', async (t) => {
  const db = await tempModel(t);
  const mr = mrDetailNode(7, T2, {
    reviewers: { nodes: [{ username: 'bob', mergeRequestInteraction: { reviewState: 'REQUESTED_CHANGES' } }] },
    notes: notesOf([noteNode(1), noteNode(2, { system: true, body: 'requested changes' })]),
  });
  const first = syncOn(db, [mrPageAnswer(mr)]);
  assert.deepEqual(await refetchGitlabPr(first.sync, GL_REPO, 7), { outcome: 'changed', kinds: ['issues', 'repo', 'pulls', 'comments'] });
  assert.deepEqual(first.calls.map((c) => [c.query === GITLAB_MR_PAGE_QUERY, c.variables]), [[true, { fullPath: GL_REPO, iid: '7', after: null }]]);
  assert.deepEqual(first.gets, [GL_PROJECT_PATH, closesPath(7)]);
  const page = db.prPage(GL_SOURCE, GL_REPO, 7);
  assert.ok(page?.pull !== undefined);
  assert.deepEqual([page.issue.title, page.pull.headRef, page.pull.baseOwner, page.pull.additions, page.pull.decision], ['MR 7', 'feature', 'acme/platform', 10, 'changes']);
  assert.deepEqual(page.pull.requested, [{ reviewer: 'bob', team: false }]);
  assert.deepEqual(page.pull.closes, [{ repository: GL_REPO, number: 12, url: ISSUE_URL }]);
  assert.deepEqual(page.repo?.methods, ['merge', 'squash']);
  assert.deepEqual(page.comments.map((c) => [c.nodeId, c.url]), [[noteId(1), `${MR_URL}#note_1`]]);
  assert.deepEqual(page.reviews.map((r) => [r.nodeId, r.state]), [[noteId(2), 'CHANGES_REQUESTED']]);
  assert.deepEqual(page.checks, [], 'its pipeline has no job');
  assert.deepEqual(await refetchGitlabPr(syncOn(db, [mrPageAnswer(mr)]).sync, GL_REPO, 7), { outcome: 'unchanged', kinds: [] });
});

const jobs = (...nodes: unknown[]): unknown => mrCi(pipeline(nodes));
const withPipeline = (status: string): unknown => mrPageAnswer(mrDetailNode(7, T2, { headPipeline: { status } }));

test('a refetch stores the head\'s jobs with the page, and the page\'s state is the pipeline\'s: an allowed failure is listed under a success (#790)', async (t) => {
  const db = await tempModel(t);
  const ran = job(1, 'build', 'SUCCESS', { startedAt: T1, finishedAt: T2 });
  const { sync } = syncOn(db, [withPipeline('SUCCESS')], REST, { jobs: [jobs(ran, job(2, 'lint', 'FAILED', { allowFailure: true }))] });
  assert.deepEqual((await refetchGitlabPr(sync, GL_REPO, 7)).kinds, ['issues', 'repo', 'pulls']);
  const page = db.prPage(GL_SOURCE, GL_REPO, 7);
  assert.ok(page !== undefined);
  assert.deepEqual(prDataOf(page, 'ana', GL_HOST).checks, {
    state: 'success', at: T2, items: [
      { name: 'build', state: 'success', url: 'https://gitlab.com/acme/app/-/jobs/1', at: T2, startedAt: T1 }, { name: 'lint', state: 'failure', url: 'https://gitlab.com/acme/app/-/jobs/2' },
    ],
  });
  assert.equal(prDataOf(page, 'ana', 'github.com').checks?.state, 'failure', 'on GitHub, the worst item\'s');
});

test('a failed job read keeps the stored jobs and the page, is logged, and leaves the pipeline unsaid so the next round reads them (#790)', async (t) => {
  const db = await tempModel(t);
  await refetchGitlabPr(syncOn(db, [withPipeline('RUNNING')], REST, { jobs: [jobs(job(1, 'build', 'RUNNING'))] }).sync, GL_REPO, 7);
  const errors: string[] = [];
  const { sync } = syncOn(db, [mrPageAnswer(mrDetailNode(7, T3, { title: 'renamed', headPipeline: { status: 'SUCCESS' } }))], REST, { jobs: [new Error('gitlab api: HTTP 502')] });
  await refetchGitlabPr({ ...sync, log: { ...quiet, error: (line: string): void => { errors.push(line); } } }, GL_REPO, 7);
  const page = db.prPage(GL_SOURCE, GL_REPO, 7);
  assert.deepEqual([page?.issue.title, page?.checks.map((c) => c.state), page?.pull?.checks], ['renamed', ['pending'], null]);
  assert.deepEqual(errors, ['read model: the jobs of gitlab.com/acme/platform/app!7 were not read: gitlab api: HTTP 502']);
});

test('a note GitLab no longer lists is removed; an approver without a note gets an approval and an approval reset on push a dismissal (#1056)', async (t) => {
  const db = await tempModel(t);
  const approved = noteNode(2, { system: true, body: 'approved this merge request', author: { username: 'caio' } });
  await refetchGitlabPr(syncOn(db, [mrPageAnswer(mrDetailNode(7, T2, { approved: true, approvedBy: { nodes: [{ username: 'caio' }] }, notes: notesOf([noteNode(1), approved]) }))]).sync, GL_REPO, 7);
  const reset = mrDetailNode(7, T3, { approved: true, approvedBy: { nodes: [{ username: 'bob' }] }, notes: notesOf([approved]) });
  const { kinds } = await refetchGitlabPr(syncOn(db, [mrPageAnswer(reset)]).sync, GL_REPO, 7);
  assert.ok(kinds.includes('comments') && kinds.includes('pulls'), kinds.join(','));
  const page = db.prPage(GL_SOURCE, GL_REPO, 7);
  assert.deepEqual(page?.comments, []);
  assert.deepEqual(page?.reviews.map((r) => [r.author, r.state, r.submittedAt]), [['caio', 'APPROVED', T1], ['bob', 'APPROVED', T3], ['caio', 'DISMISSED', T3]]);
  assert.equal(approvalsOf(page?.reviews ?? []), 1);
});

test('a failed read stores nothing; a null MR removes its rows and answers gone (#1056)', async (t) => {
  const db = await tempModel(t);
  await refetchGitlabPr(syncOn(db, [mrPageAnswer(mrDetailNode(7, T2))]).sync, GL_REPO, 7);
  const failing = syncOn(db, [mrPageAnswer(mrDetailNode(7, T3, { title: 'renamed' }))], { ...REST, [closesPath(7)]: new Error('gitlab api: HTTP 502') });
  await assert.rejects(refetchGitlabPr(failing.sync, GL_REPO, 7), /HTTP 502/);
  assert.equal(db.prPage(GL_SOURCE, GL_REPO, 7)?.issue.title, 'MR 7', 'no write before every read answered');
  assert.deepEqual(await refetchGitlabPr(syncOn(db, [mrPageAnswer(null)]).sync, GL_REPO, 7), { outcome: 'gone', kinds: ['issues'] });
  assert.equal(db.prPage(GL_SOURCE, GL_REPO, 7), undefined);
  assert.deepEqual(await refetchGitlabPr(syncOn(db, [mrPageAnswer(null)]).sync, GL_REPO, 7), { outcome: 'gone', kinds: [] });
});

test('notes past the first 100 are read by the notes cursor before anything is stored; an unknown state stores nothing and answers skipped (#1056)', async (t) => {
  const db = await tempModel(t);
  const { sync, calls } = syncOn(db, [mrPageAnswer(mrDetailNode(7, T2, { notes: notesOf([noteNode(1)], 'n1') })), mrNotesAnswer([noteNode(2, { createdAt: T2 })])]);
  await refetchGitlabPr(sync, GL_REPO, 7);
  assert.deepEqual(calls.map((c) => [c.query === GITLAB_MR_NOTES_QUERY, c.variables.after]), [[false, null], [true, 'n1']]);
  assert.deepEqual(db.prPage(GL_SOURCE, GL_REPO, 7)?.comments.map((c) => c.nodeId), [noteId(1), noteId(2)]);
  const odd = syncOn(db, [mrPageAnswer(mrDetailNode(8, T2, { state: 'a_state_to_come' }))]);
  assert.deepEqual(await refetchGitlabPr(odd.sync, GL_REPO, 8), { outcome: 'skipped', kinds: [] });
  assert.deepEqual([odd.gets, db.prPage(GL_SOURCE, GL_REPO, 8)], [[], undefined]);
});

test('the loop\'s refetch names what it wrote; no account and a rate limit answer skipped at debug, any other failure failed at error (#1056)', async (t) => {
  const db = await tempModel(t);
  const notified: [string, SyncKind[]][] = [];
  const [debug, errors]: [string[], string[]] = [[], []];
  let answers: unknown[] = [mrPageAnswer(mrDetailNode(7, T2))];
  let connected = true;
  const deps: GitlabRoundDeps = {
    db, now: NOW, isStopped: () => false,
    access: async () => (connected ? { source: GL_SOURCE, api: fakeGitlab(answers, REST).api } : undefined),
    notify: (repository, kinds) => { notified.push([repository, kinds]); },
    log: { debug: (message: string): void => { debug.push(message); }, error: (message: string): void => { errors.push(message); } },
  };
  assert.equal(await refetchGitlabPage(deps, GL_HOST, GL_REPO, 7), 'changed');
  assert.deepEqual(notified, [[GL_REPO, ['issues', 'repo', 'pulls']]]);
  answers = [new SourceRateLimitError(RETRY_AT)];
  assert.equal(await refetchGitlabPage(deps, GL_HOST, GL_REPO, 7), 'skipped');
  answers = [new Error('gitlab api: HTTP 502')];
  assert.equal(await refetchGitlabPage(deps, GL_HOST, GL_REPO, 7), 'failed');
  connected = false;
  assert.equal(await refetchGitlabPage(deps, GL_HOST, GL_REPO, 7), 'skipped');
  assert.deepEqual(errors, ['read model: the refetch of gitlab.com/acme/platform/app!7 failed: gitlab api: HTTP 502']);
  assert.deepEqual(debug, [
    `read model: the refetch of gitlab.com/acme/platform/app!7 waits for its rate limit until ${RETRY_AT}`,
    'read model: gitlab.com/acme/platform/app!7 is not read: no GitLab account for gitlab.com',
  ]);
  assert.equal(notified.length, 1);
});
