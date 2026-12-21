import { test } from 'node:test';
import assert from 'node:assert/strict';
import { namespaced } from '../../src/source.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { editComment as editClickup, postComment as postClickup } from '../../src/sources/clickup-queries.js';
import { githubDocuments } from '../../src/sources/github-documents.js';
import { ADD_DOCUMENT, EDIT_DOCUMENT } from '../../src/sources/github-mutations.js';
import { JiraHttpError, JiraNotFoundError } from '../../src/sources/jira-fetch.js';
import type { Gql, Source } from '../../src/types.js';
import { GITHUB_ENTRY } from '../fakes.js';
import { fakeClickupApi } from './clickup-fakes.js';
import { adapter, fakeJira } from './jira-fakes.js';

// #1262: each source's two writes of a document's comment

type Sent = [string, Record<string, unknown> | undefined];
function github(answer: () => unknown): { documents: ReturnType<typeof githubDocuments>; sent: Sent[] } {
  const sent: Sent[] = [];
  const gql: Gql = async (query, variables) => { sent.push([query, variables]); return answer(); };
  const contents: Record<string, { __typename: 'Issue' | 'DraftIssue'; id: string }> = { P1: { __typename: 'Issue', id: 'I_1' }, P2: { __typename: 'DraftIssue', id: 'D_2' } };
  return { documents: githubDocuments(gql, async (itemId) => contents[itemId]), sent };
}

test('GitHub: create comments the item\'s issue and answers the comment\'s node id; edit updates that node (#1262)', async () => {
  const made = github(() => ({ addComment: { commentEdge: { node: { id: 'IC_1' } } } }));
  assert.equal(await made.documents.create('P1', '## x'), 'IC_1');
  assert.deepEqual(made.sent, [[ADD_DOCUMENT, { id: 'I_1', body: '## x' }]]);
  const edited = github(() => ({ updateIssueComment: { issueComment: { id: 'IC_1' } } }));
  assert.equal(await edited.documents.edit('P1', 'IC_1', '## y'), true);
  assert.deepEqual(edited.sent, [[EDIT_DOCUMENT, { id: 'IC_1', body: '## y' }]]);
});

test('GitHub: a comment it no longer resolves is gone, any other refusal rejects, and an item that is not an issue is refused before any call (#1262)', async () => {
  const gone = github(() => { throw new Error("gh api graphql: gh: Could not resolve to a node with the global id of 'IC_1'."); });
  assert.equal(await gone.documents.edit('P1', 'IC_1', 'x'), false);
  const refused = github(() => { throw new Error('github graphql: HTTP 502'); });
  await assert.rejects(refused.documents.edit('P1', 'IC_1', 'x'), /502/);
  for (const item of ['P2', 'P9']) await assert.rejects(refused.documents.create(item, 'x'), /needs an issue/);
  assert.equal(refused.sent.length, 1);
  await assert.rejects(github(() => ({ addComment: null })).documents.create('P1', 'x'), /no comment/);
});

test('Jira: create posts ADF and answers the id; edit puts it, false on a 404 and a rejection on any other status (#1262)', async () => {
  const comment = 'PUT /issue/10001/comment/55';
  const fake = fakeJira({ 'POST /issue/10001/comment': [{ id: '55' }], [comment]: [{ id: '55' }, new JiraNotFoundError(), new JiraHttpError(403, [])] });
  const documents = adapter({ call: fake.call }).documents!;
  assert.equal(await documents.create('10001', '## Design'), '55');
  assert.equal(await documents.edit('10001', '55', '## Design'), true);
  assert.equal(await documents.edit('10001', '55', '## Design'), false);
  await assert.rejects(documents.edit('10001', '55', '## Design'), /403/);
  assert.equal((fake.bodies[0] as { body: { type: string } }).body.type, 'doc');
  assert.deepEqual(fake.bodies[1], fake.bodies[0]);
});

test('ClickUp: create sends Markdown and notifies no one; edit sends plain text with no assignee, false on a 404 (#1262)', async () => {
  const fake = fakeClickupApi({ 'POST /v2/task/a/comment': [{ id: 458 }, { id: '459' }], 'PUT /v2/comment/458': [undefined, new ClickupHttpError(404), new ClickupHttpError(500)] });
  assert.equal(await postClickup(fake.call, 'a', '## x'), '458');
  assert.equal(await postClickup(fake.call, 'a', '## x'), '459');
  assert.equal(await editClickup(fake.call, '458', '## y'), true);
  assert.equal(await editClickup(fake.call, '458', '## y'), false);
  await assert.rejects(editClickup(fake.call, '458', '## y'), /500/);
  assert.deepEqual([fake.bodies[0], fake.bodies[2]], [{ comment_markdown: '## x', notify_all: false }, { comment_text: '## y', resolved: false }]);
});

test('namespaced hands documents the source\'s own item id, and a source without them has none (#1262)', async () => {
  const asked: string[] = [];
  const bare = { listItems: async () => [] } as unknown as Source;
  const own = { ...bare, documents: { create: async (id: string) => { asked.push(id); return 'c'; }, edit: async (id: string, comment: string) => { asked.push(`${id} ${comment}`); return true; } } };
  const { documents } = namespaced(GITHUB_ENTRY, own);
  await documents!.create(`${GITHUB_ENTRY.name}:P1`, 'x');
  await documents!.edit(`${GITHUB_ENTRY.name}:P1`, 'c', 'x');
  assert.deepEqual(asked, ['P1', 'P1 c']);
  assert.equal(namespaced(GITHUB_ENTRY, bare).documents, undefined);
});
