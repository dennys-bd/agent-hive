import { test } from 'node:test';
import assert from 'node:assert/strict';
import { namespaced } from '../../src/source.js';
import { ClickupHttpError } from '../../src/sources/clickup-fetch.js';
import { editComment as editClickup, postComment as postClickup } from '../../src/sources/clickup-queries.js';
import { createClickupSource } from '../../src/sources/clickup.js';
import { githubDocuments } from '../../src/sources/github-documents.js';
import { ADD_DOCUMENT, EDIT_DOCUMENT } from '../../src/sources/github-mutations.js';
import { JiraHttpError, JiraNotFoundError } from '../../src/sources/jira-fetch.js';
import type { Gql, Source } from '../../src/types.js';
import { CLICKUP_ENTRY, GITHUB_ENTRY } from '../fakes.js';
import { fakeClickupApi } from './clickup-fakes.js';
import { adapter, fakeJira, issue, seeded } from './jira-fakes.js';

// #1262: each source's two writes of a document's comment

type Sent = [string, Record<string, unknown> | undefined];
function github(answer: () => unknown): { documents: ReturnType<typeof githubDocuments>; sent: Sent[] } {
  const sent: Sent[] = [];
  const gql: Gql = async (query, variables) => { sent.push([query, variables]); return answer(); };
  const contents: Record<string, { __typename: 'Issue' | 'DraftIssue'; id: string }> = { P1: { __typename: 'Issue', id: 'I_1' }, P2: { __typename: 'DraftIssue', id: 'D_2' } };
  return { documents: githubDocuments(gql, async (itemId) => contents[itemId]), sent };
}

const NODE = { id: 'IC_1', url: 'https://github.com/o/r/issues/1#issuecomment-1' };

test('GitHub: create comments the item\'s issue and answers the comment\'s node id and link; edit updates that node (#1262, #1315)', async () => {
  const made = github(() => ({ addComment: { commentEdge: { node: NODE } } }));
  assert.deepEqual(await made.documents.create('P1', '## x'), NODE);
  assert.deepEqual(made.sent, [[ADD_DOCUMENT, { id: 'I_1', body: '## x' }]]);
  const edited = github(() => ({ updateIssueComment: { issueComment: NODE } }));
  assert.deepEqual(await edited.documents.edit('P1', 'IC_1', '## y'), NODE);
  assert.deepEqual(edited.sent, [[EDIT_DOCUMENT, { id: 'IC_1', body: '## y' }]]);
  for (const mutation of [ADD_DOCUMENT, EDIT_DOCUMENT]) assert.match(mutation, /\{ id url \}/);
});

test('GitHub: a comment it no longer resolves is gone, any other refusal rejects, and an item that is not an issue is refused before any call (#1262)', async () => {
  const gone = github(() => { throw new Error("gh api graphql: gh: Could not resolve to a node with the global id of 'IC_1'."); });
  assert.equal(await gone.documents.edit('P1', 'IC_1', 'x'), undefined);
  const refused = github(() => { throw new Error('github graphql: HTTP 502'); });
  await assert.rejects(refused.documents.edit('P1', 'IC_1', 'x'), /502/);
  for (const item of ['P2', 'P9']) await assert.rejects(refused.documents.create(item, 'x'), /needs an issue/);
  assert.equal(refused.sent.length, 1);
  for (const addComment of [null, { commentEdge: { node: { id: 'IC_1' } } }]) await assert.rejects(github(() => ({ addComment })).documents.create('P1', 'x'), /no comment/);
  await assert.rejects(github(() => ({ updateIssueComment: { issueComment: { id: 'IC_1' } } })).documents.edit('P1', 'IC_1', 'x'), /no comment/);
});

test('Jira: create posts ADF and answers the id and the link; edit puts it, undefined on a 404 and a rejection on any other status (#1262, #1315)', async () => {
  const comment = 'PUT /issue/10001/comment/55';
  const fake = fakeJira({ 'POST /issue/10001/comment': [{ id: '55' }], [comment]: [{ id: '55' }, new JiraNotFoundError(), new JiraHttpError(403, [])] });
  const documents = adapter({ call: fake.call, db: await seeded([issue(1, 'To Do')]) }).documents!;
  const made = { id: '55', url: 'https://acme.example/browse/ABC-1?focusedCommentId=55' };
  assert.deepEqual(await documents.create('10001', '## Design'), made);
  assert.deepEqual(await documents.edit('10001', '55', '## Design'), made);
  assert.equal(await documents.edit('10001', '55', '## Design'), undefined);
  await assert.rejects(documents.edit('10001', '55', '## Design'), /403/);
  assert.equal((fake.bodies[0] as { body: { type: string } }).body.type, 'doc');
  assert.deepEqual(fake.bodies[1], fake.bodies[0]);
});

test('Jira: the key is read before the comment is written, so a failed read leaves no comment behind (#1315)', async () => {
  const fake = fakeJira({ 'GET /issue/10001': [new JiraHttpError(500, []), new JiraHttpError(500, [])] });
  const documents = adapter({ call: fake.call }).documents!;
  await assert.rejects(documents.create('10001', 'x'), /500/);
  await assert.rejects(documents.edit('10001', '55', 'x'), /500/);
  assert.deepEqual(fake.sent, ['GET /issue/10001', 'GET /issue/10001']);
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

test('ClickUp: the adapter answers the comment\'s id and link, and undefined on a 404 (#1315)', async () => {
  const fake = fakeClickupApi({ 'POST /v2/task/a/comment': [{ id: 458 }], 'PUT /v2/comment/458': [undefined, new ClickupHttpError(404)] });
  const credential = async () => ({ token: 'fake-token-1315', userId: '7', name: 'Ana Lima', teamName: 'Acme' });
  const { documents } = createClickupSource(CLICKUP_ENTRY, [{ column: 'To Do', by: 'fila' }], { call: fake.call, credential, renewName: async () => {} });
  const made = { id: '458', url: 'https://app.clickup.com/t/a?comment=458' };
  assert.deepEqual(await documents!.create('a', '## x'), made);
  assert.deepEqual(await documents!.edit('a', '458', '## y'), made);
  assert.equal(await documents!.edit('a', '458', '## y'), undefined);
});

test('namespaced hands documents the source\'s own item id, and a source without them has none (#1262)', async () => {
  const asked: string[] = [];
  const bare = { listItems: async () => [] } as unknown as Source;
  const own = { ...bare, documents: { create: async (id: string) => { asked.push(id); return NODE; }, edit: async (id: string, comment: string) => { asked.push(`${id} ${comment}`); return NODE; } } };
  const { documents } = namespaced(GITHUB_ENTRY, own);
  await documents!.create(`${GITHUB_ENTRY.name}:P1`, 'x');
  await documents!.edit(`${GITHUB_ENTRY.name}:P1`, 'c', 'x');
  assert.deepEqual(asked, ['P1', 'P1 c']);
  assert.equal(namespaced(GITHUB_ENTRY, bare).documents, undefined);
});
