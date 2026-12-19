import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeStateOfMr, mrIdsPageOf, mrPageOf, type MrRows } from '../../src/read-model/gitlab-normalize.js';
import { GL_HEAD, GL_HOST, GL_PROJECT, GL_REPO, GL_SOURCE, mrId, mrIdsPage, mrNode, mrPage, T1, T2, T3 } from './fixtures.js';

const rowsOf = (...nodes: unknown[]): MrRows[] => mrPageOf(GL_HOST, GL_SOURCE, GL_REPO, mrPage(nodes)).mrs;
const decisionOf = (extra: Record<string, unknown>): MrRows['read']['decision'] | undefined => rowsOf(mrNode(1, T1, extra))[0]?.read.decision;
const reviewer = (reviewState: string | null): Record<string, unknown> => ({ mergeRequestInteraction: reviewState === null ? null : { reviewState } });
const APPROVER = { nodes: [{ username: 'bob' }] };

test('a page answers the project\'s repos row and each MR as its issue row, flags, read and poll, with the cursor and the next page (#1055)', () => {
  const page = mrPageOf(GL_HOST, GL_SOURCE, GL_REPO, mrPage([mrNode(7, T2)], 'c1'));
  assert.deepEqual(page.repo, {
    source: GL_SOURCE, repository: GL_REPO, url: 'https://gitlab.com/acme/platform/app', canPush: true, issuesEnabled: false, forkParent: null, pushedAt: T2, methods: [],
  });
  const key = { source: GL_SOURCE, nodeId: mrId(7), repository: GL_REPO, number: 7 };
  assert.deepEqual(page.mrs, [{
    key,
    issue: {
      ...key, kind: 'pr', state: 'open', title: 'MR 7', body: 'body 7', author: 'ana', labels: ['bug'], assignees: ['ana', 'bob'],
      createdAt: T1, updatedAt: T2, closedAt: null, comments: 2,
    },
    flags: { ...key, draft: false, mergedAt: null },
    read: { decision: null, readAt: T2 },
    poll: { headSha: GL_HEAD, mergeState: 'clean', checks: null },
  }]);
  assert.deepEqual([page.skipped, page.last, page.next], [[], T2, 'c1']);
  assert.deepEqual(mrPageOf(GL_HOST, GL_SOURCE, GL_REPO, mrPage([])), { repo: page.repo, mrs: [], skipped: [] }, 'an empty page moves no cursor');
});

test('an MR\'s checks are its pipeline\'s verdict: a skipped one and none say nothing, any status not ended is pending (#790)', () => {
  const cases: [string | null, string | null][] = [
    ['SUCCESS', 'success'], ['FAILED', 'failure'], ['CANCELED', 'failure'], ['SKIPPED', null], [null, null], ['RUNNING', 'pending'], ['MANUAL', 'pending'], ['A_STATUS_TO_COME', 'pending'],
  ];
  for (const [status, checks] of cases) {
    assert.equal(rowsOf(mrNode(1, T1, { headPipeline: status === null ? null : { status } }))[0]?.poll.checks, checks, String(status));
  }
});

test('every detailedMergeStatus of the map, and any other, reads its merge state (#1055)', () => {
  const blocked = ['CI_MUST_PASS', 'CI_STILL_RUNNING', 'NOT_APPROVED', 'REQUESTED_CHANGES', 'DISCUSSIONS_NOT_RESOLVED', 'BLOCKED_STATUS', 'NOT_OPEN',
    'EXTERNAL_STATUS_CHECKS', 'JIRA_ASSOCIATION_MISSING', 'SECURITY_POLICY_VIOLATIONS'];
  const unknown = ['CHECKING', 'UNCHECKED', 'PREPARING', 'APPROVALS_SYNCING', 'A_STATUS_TO_COME'];
  const cases: [string | null, string][] = [
    ['MERGEABLE', 'clean'], ['CONFLICT', 'conflicts'], ['BROKEN_STATUS', 'conflicts'], ['NEED_REBASE', 'behind'], ['DRAFT_STATUS', 'draft'],
    ...blocked.map((status): [string, string] => [status, 'blocked']), ...unknown.map((status): [string, string] => [status, 'unknown']), [null, 'unknown'],
  ];
  for (const [status, state] of cases) assert.equal(mergeStateOfMr(status), state, String(status));
  assert.equal(rowsOf(mrNode(1, T1, { detailedMergeStatus: 'NEED_REBASE' }))[0]?.poll.mergeState, 'behind', 'read off the wire');
});

test('the decision: changes from any reviewer over an approval, approved only with an approver, pending with approvals left or a reviewer, else none (#1055)', () => {
  assert.equal(decisionOf({ approved: true, approvedBy: APPROVER, reviewers: { nodes: [reviewer('APPROVED'), reviewer('REQUESTED_CHANGES')] } }), 'changes');
  assert.equal(decisionOf({ approved: true, approvedBy: APPROVER }), 'approved');
  assert.equal(decisionOf({ approved: true }), null, 'a project with no approval rule answers approved with nobody approving');
  assert.equal(decisionOf({ approvalsLeft: 1 }), 'pending', 'approvals left');
  assert.equal(decisionOf({ reviewers: { nodes: [reviewer(null)] } }), 'pending', 'a reviewer assigned, no review yet');
  assert.equal(decisionOf({ approvalsLeft: null }), null);
});

test('merged and closed are both a closed row, told apart by merged_at; locked is open, and a merge with no recorded time still reads merged (#1055)', () => {
  const [merged, closed, untimed, locked] = rowsOf(
    mrNode(1, T3, { state: 'merged', mergedAt: T2 }),
    mrNode(2, T3, { state: 'closed', closedAt: T2 }),
    mrNode(3, T3, { state: 'merged' }),
    mrNode(4, T3, { state: 'locked', closedAt: T1 }),
  );
  assert.deepEqual([merged?.issue.state, merged?.issue.closedAt, merged?.flags.mergedAt], ['closed', T2, T2]);
  assert.deepEqual([closed?.issue.state, closed?.issue.closedAt, closed?.flags.mergedAt], ['closed', T2, null]);
  assert.equal(untimed?.flags.mergedAt, T3, 'at its last update');
  assert.deepEqual([locked?.issue.state, locked?.issue.closedAt, locked?.flags.mergedAt], ['open', null, null], 'a merge in flight');
});

test('an MR of a state the Hive does not know is skipped by iid, its row untouched, and the cursor still moves past it (#1055)', () => {
  const page = mrPageOf(GL_HOST, GL_SOURCE, GL_REPO, mrPage([mrNode(1, T1), mrNode(2, T2, { state: 'archived' })]));
  assert.deepEqual([page.mrs.map((mr) => mr.key.number), page.skipped, page.last], [[1], ['2'], T2]);
});

test('an answer of the wrong shape throws, naming what; no field is guessed (#1055)', () => {
  const noCursor = { data: { project: { ...GL_PROJECT, mergeRequests: { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] } } } };
  const cases: [string, unknown, RegExp][] = [
    ['no data', {}, /unexpected data/],
    ['no project', { data: { project: null } }, /no GitLab project acme\/platform\/app/],
    ['an iid that is no number', mrPage([mrNode(1, T1, { iid: 'x' })]), /unexpected iid/],
    ['labels that are no list', mrPage([mrNode(1, T1, { labels: { nodes: 'bug' } })]), /unexpected labels/],
    ['a draft that is no flag', mrPage([mrNode(1, T1, { draft: 'yes' })]), /unexpected draft/],
    ['a next page with no cursor', noCursor, /unexpected endCursor/],
    ['push rights that are no flag', mrPage([], null, { ...GL_PROJECT, userPermissions: { pushCode: 'yes' } }), /unexpected pushCode/],
  ];
  for (const [name, body, error] of cases) assert.throws(() => mrPageOf(GL_HOST, GL_SOURCE, GL_REPO, body), error, name);
});

test('an id page answers its ids and the next cursor (#1055)', () => {
  assert.deepEqual(mrIdsPageOf(GL_REPO, mrIdsPage([mrId(1), mrId(2)], 'c2')), { ids: [mrId(1), mrId(2)], next: 'c2' });
  assert.deepEqual(mrIdsPageOf(GL_REPO, mrIdsPage([])), { ids: [] });
  assert.throws(() => mrIdsPageOf(GL_REPO, { data: { project: null } }), /no GitLab project/);
});
