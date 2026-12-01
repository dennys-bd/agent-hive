import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  approvalFixesOf, closesOf, commentsOf, GITLAB_MR_NOTES_QUERY, GITLAB_MR_PAGE_QUERY, methodsOf, mrNotesPageOf, type MrNote, mrPageRowsOf, noteReviewsOf,
} from '../../src/read-model/gitlab-details.js';
import type { PullKey, ReviewRow } from '../../src/read-model/rows.js';
import { approvalsOf } from '../../src/read-model/views.js';
import type { MergeMethod } from '../../src/types.js';
import { GL_HOST, GL_REPO, GL_SOURCE, mrDetailNode, mrId, mrNotesAnswer, mrPageAnswer, noteId, noteNode, notesOf, T1, T2, T3 } from './fixtures.js';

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

test('the closing issues are the entries with an iid, their repository read from references.full; an external tracker\'s entry is left out (#1056)', () => {
  const url = 'https://gitlab.com/acme/platform/app/-/issues/12';
  assert.deepEqual(closesOf([{ iid: 12, web_url: url, references: { full: 'acme/platform/app#12' } }, { id: 'JIRA-1', title: 'external' }]), [
    { repository: GL_REPO, number: 12, url },
  ]);
});
