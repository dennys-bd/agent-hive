import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type GitlabGraphqlAccess, readMrReviews } from '../../src/gitlab/pr-reviews.js';

// A wait's read of an MR's reviews (#1185): what GitLab's answer means, and what a failure costs.

const MR = 'https://gitlab.com/acme/platform/app/-/merge_requests/7';
const SELF = 'https://git.example.com/acme/app/-/merge_requests/3';

const reviewer = (username: string, reviewState: string | null) => ({ username, mergeRequestInteraction: reviewState === null ? null : { reviewState } });
const note = (id: string, username: string, at: string, extra: Record<string, unknown> = {}) =>
  ({ id, system: true, body: 'requested changes', createdAt: `2026-12-${at}T10:00:00Z`, author: { username }, ...extra });
interface Mr { approved?: unknown; approvedBy?: string[]; reviewers?: unknown[]; notes?: unknown[] }
const mr = ({ approved = false, approvedBy = [], reviewers = [], notes = [] }: Mr): unknown =>
  ({ data: { project: { mergeRequest: { approved, approvedBy: { nodes: approvedBy.map((username) => ({ username })) }, reviewers: { nodes: reviewers }, notes: { nodes: notes } } } } });

// A GitLab per host answering every query with one body; a host with no entry has no account
function fakeAccess(hosts: Record<string, unknown>): { access: GitlabGraphqlAccess; asked: unknown[] } {
  const asked: unknown[] = [];
  const access: GitlabGraphqlAccess = async (host) => (Object.hasOwn(hosts, host)
    ? { graphql: async (_query, variables) => { asked.push({ host, ...variables }); return { body: hosts[host] }; } }
    : undefined);
  return { access, asked };
}
const readOne = async (answer: unknown) => {
  const { reads, failures } = await readMrReviews([MR], fakeAccess({ 'gitlab.com': answer }).access);
  assert.deepEqual(failures, []);
  return reads[0];
};

test('an MR is asked for by its full path and iid, and reads approved once GitLab says so and someone approved (#1185)', async () => {
  const { access, asked } = fakeAccess({ 'gitlab.com': mr({ approved: true, approvedBy: ['ana', 'bia'] }) });
  assert.deepEqual(await readMrReviews([MR], access), { reads: [{ url: MR, decision: 'approved', changes: [], approvals: 2 }], failures: [] });
  assert.deepEqual(asked, [{ host: 'gitlab.com', fullPath: 'acme/platform/app', iid: '7' }]);
});

test('an MR nobody approved is pending even when GitLab calls it approved, and so is one with approvals missing (#1185)', async () => {
  assert.deepEqual(await readOne(mr({ approved: true })), { url: MR, decision: 'pending', changes: [], approvals: 0 });
  assert.deepEqual(await readOne(mr({ approvedBy: ['ana'], reviewers: [reviewer('bia', 'UNREVIEWED'), reviewer('caio', null)] })), { url: MR, decision: 'pending', changes: [], approvals: 1 });
});

test('a standing request reads changes with its latest note\'s id, over an approval too; each reviewer asking gives one (#1185)', async () => {
  const notes = [note('N1', 'ana', '01'), note('N3', 'ana', '03'), note('N2', 'ana', '02'), note('B1', 'bia', '02')];
  const one = await readOne(mr({ approved: true, approvedBy: ['bia'], reviewers: [reviewer('ana', 'REQUESTED_CHANGES'), reviewer('bia', 'APPROVED')], notes }));
  assert.deepEqual(one, { url: MR, decision: 'changes', changes: ['N3'], approvals: 1 });
  const two = await readOne(mr({ reviewers: [reviewer('ana', 'REQUESTED_CHANGES'), reviewer('bia', 'REQUESTED_CHANGES')], notes }));
  assert.deepEqual(two.changes, ['N3', 'B1']);
  const tied = await readOne(mr({ reviewers: [reviewer('ana', 'REQUESTED_CHANGES')], notes: [note('T1', 'ana', '01'), note('T2', 'ana', '01')] }));
  assert.deepEqual(tied.changes, ['T2'], 'the later in the list');
});

test('a reviewer who asked and then approved gives no id; a request with no note of its own gives changes and no id (#1185)', async () => {
  const approved = await readOne(mr({ approved: true, approvedBy: ['ana'], reviewers: [reviewer('ana', 'APPROVED')], notes: [note('N1', 'ana', '01')] }));
  assert.deepEqual([approved.decision, approved.changes], ['approved', []]);
  const notes = [note('C1', 'ana', '01', { system: false }), note('B1', 'bia', '01'), note('G1', 'ana', '02', { author: null }), note('A1', 'ana', '03', { body: 'added 1 commit' })];
  const noNote = await readOne(mr({ reviewers: [reviewer('ana', 'REQUESTED_CHANGES')], notes }));
  assert.deepEqual([noNote.decision, noNote.changes], ['changes', []]);
});

test('a project or an MR that is not there, and an answer of the wrong shape, each fail with no read (#1185)', async () => {
  const bad = [{ data: { project: null } }, { data: { project: { mergeRequest: null } } }, mr({ approved: 'yes' }), mr({ notes: [{ id: 'N1' }] }), mr({ notes: [note('N1', 'ana', 'x')] }), mr({ reviewers: [null] })];
  for (const answer of bad) {
    const { reads, failures } = await readMrReviews([MR], fakeAccess({ 'gitlab.com': answer }).access);
    assert.deepEqual([reads, failures.length], [[], 1], JSON.stringify(answer));
    assert.match(failures[0], /^gitlab\.com #7: /);
  }
});

test('a host with no account fails once for its MRs, and the other host is still read (#1185)', async () => {
  const { reads, failures } = await readMrReviews([SELF, SELF.replace('/3', '/4'), MR], fakeAccess({ 'gitlab.com': mr({ approved: true, approvedBy: ['ana'] }) }).access);
  assert.deepEqual([reads.map((r) => r.url), failures], [[MR], ['git.example.com: no account']]);
});
