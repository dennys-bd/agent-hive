import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JiraIssue } from '../../src/sources/jira-queries.js';
import type { StoredSourceItem } from '../../src/read-model/source-items.js';
import { groupUnderParents, linksOf } from '../../src/sources/jira-tree.js';
import type { JiraTree, SourceItem } from '../../src/types.js';
import { adapter, fakeJira, issue, read, seeded } from './jira-fakes.js';

// #830: a Jira project's tree from the parent field, by the source's two toggles and its epics keys
const EPIC = { name: 'Epic', hierarchyLevel: 1 };
const STORY = { name: 'Story', hierarchyLevel: 0 };
const SUBTASK = { name: 'Sub-task', hierarchyLevel: -1 };
const under = (n: number) => ({ id: String(10000 + n), key: `ABC-${n}` });
const DONE = { name: 'Done', statusCategory: { key: 'done' } };

// ABC-1 epic > ABC-2 story > ABC-3 subtask (To Do) and ABC-4 subtask (Done)
const tree = (): JiraIssue[] => [
  issue(1, 'To Do', { issuetype: EPIC }),
  issue(2, 'To Do', { issuetype: STORY, parent: under(1) }),
  issue(3, 'To Do', { issuetype: SUBTASK, parent: under(2) }),
  issue(4, 'Done', { issuetype: SUBTASK, parent: under(2), status: DONE }),
];
const BOTH: JiraTree = { epics: true, subtasks: true };
const links = (tasks: SourceItem[]) => tasks.map(({ item: { id, parent, children, closedChildren, epic } }) => ({ id, parent, children, closedChildren, epic }));
const listed = async (issues: JiraIssue[], source: Parameters<typeof adapter>[0]['source']) => adapter({ db: await seeded(issues), source }).listItems();

test('with both toggles on, an epic, its story and its subtasks list as three levels, a done-category child in closedChildren (#830)', async () => {
  assert.deepEqual(links(await listed(tree(), { tree: BOTH })), [
    { id: 'ABC-1', parent: undefined, children: ['10002'], closedChildren: undefined, epic: undefined },
    { id: 'ABC-2', parent: '10001', children: ['10003', '10004'], closedChildren: ['10004'], epic: undefined },
    { id: 'ABC-3', parent: '10002', children: undefined, closedChildren: undefined, epic: undefined },
  ]);
});

test('with the epic toggle off the story is a root and keeps its subtask; with the subtask toggle off the subtask is a root (#830)', async () => {
  const noEpics = links(await listed(tree(), { tree: { epics: false, subtasks: true } }));
  assert.deepEqual(noEpics.map((t) => [t.id, t.parent, t.children]), [['ABC-1', undefined, undefined], ['ABC-2', undefined, ['10003', '10004']], ['ABC-3', '10002', undefined]]);
  const noSubtasks = links(await listed(tree(), { tree: { epics: true, subtasks: false } }));
  assert.deepEqual(noSubtasks.map((t) => [t.id, t.parent, t.children]), [['ABC-1', undefined, ['10002']], ['ABC-2', '10001', undefined], ['ABC-3', undefined, undefined]]);
});

test('epics: hide drops every parent and keeps its children; show stamps each by epicFollows and switchAt, never deleting its activity (#830)', async () => {
  assert.deepEqual((await listed(tree(), { tree: BOTH, epics: 'hide' })).map((t) => t.item.id), ['ABC-3']);
  const shown = links(await listed(tree(), { tree: BOTH, epics: 'show', epicFollows: 'ahead', switchAt: 'fila' }));
  const epic = { follows: 'ahead', switchAt: 'fila', deleteActivity: false };
  assert.deepEqual(shown.map((t) => [t.id, t.epic]), [['ABC-1', epic], ['ABC-2', epic], ['ABC-3', undefined]]);
  const ignored = links(await listed(tree(), { tree: BOTH, epics: 'run' }));
  assert.deepEqual(ignored.map((t) => [t.id, t.children, t.epic]), [['ABC-1', ['10002'], undefined], ['ABC-2', ['10003', '10004'], undefined], ['ABC-3', undefined, undefined]]);
});

test('a parent outside the project, or a level above the epic, links nothing: the child is a root (#830)', async () => {
  const issues = [
    issue(1, 'To Do', { issuetype: { name: 'Initiative', hierarchyLevel: 2 } }),
    issue(2, 'To Do', { issuetype: EPIC, parent: under(1) }),
    issue(3, 'To Do', { issuetype: STORY, parent: { id: '99999', key: 'XYZ-9' } }),
  ];
  assert.deepEqual(links(await listed(issues, { tree: BOTH })).map((t) => [t.id, t.parent, t.children]), [['ABC-1', undefined, undefined], ['ABC-2', undefined, undefined], ['ABC-3', undefined, undefined]]);
});

test('children follow their parent in its column only; a child in another column keeps its place (#830)', async () => {
  const issues = [
    issue(1, 'To Do', { issuetype: EPIC }),
    issue(2, 'In Progress', { issuetype: STORY }),
    issue(3, 'To Do', { issuetype: STORY }),
    issue(4, 'To Do', { issuetype: STORY, parent: under(1) }),
    issue(5, 'In Progress', { issuetype: STORY, parent: under(1) }),
  ];
  assert.deepEqual((await listed(issues, { tree: BOTH })).map((t) => t.item.id), ['ABC-1', 'ABC-4', 'ABC-2', 'ABC-3', 'ABC-5']);
});

test('groupUnderParents places a cycle once, after the roots (#830)', () => {
  const task = (itemId: string, parent: string): SourceItem => ({ column: 'To Do', item: { itemId, id: itemId, title: itemId, body: '', url: '', parent, children: [parent] } });
  const root: SourceItem = { column: 'To Do', item: { itemId: 'r', id: 'r', title: 'r', body: '', url: '' } };
  assert.deepEqual(groupUnderParents([task('a', 'b'), root, task('b', 'a')]).map((t) => t.item.itemId), ['r', 'a', 'b']);
});

test('item() answers the re-read issue with its tree from the stored listing (#830)', async () => {
  const db = await seeded(tree());
  const reread = issue(2, 'In Progress', { issuetype: STORY, parent: under(1) });
  const answer = await adapter({ call: fakeJira({ 'GET /issue/10002': [read(reread)] }).call, db, source: { tree: BOTH } }).item('10002', '');
  assert.ok('entry' in answer);
  assert.deepEqual([answer.reason, answer.entry.column, answer.entry.item.parent, answer.entry.item.children], ['listing', 'In Progress', '10001', ['10003', '10004']]);
  const hidden = await adapter({ call: fakeJira({ 'GET /issue/10002': [read(reread)] }).call, db, source: { tree: BOTH, epics: 'hide' } }).item('10002', '');
  assert.equal(hidden.reason, 'filter', 'a parent epics: hide takes off is judged as filtered');
  const fresh = issue(5, 'To Do', { issuetype: SUBTASK, parent: under(2) }); // created after the last sync: appended to the listing
  const first = await adapter({ call: fakeJira({ 'GET /issue/10005': [read(fresh)] }).call, db: await seeded(tree()), source: { tree: BOTH } }).item('10005', '');
  assert.ok('entry' in first);
  assert.equal(first.entry.item.parent, '10002');
});

test('tree() gives the stored issues of a listed task\'s tree that listItems left out, done by their status category; hide gives an empty tree (#1213)', async () => {
  const filter = [{ field: 'label' as const, op: 'any' as const, values: ['api'] }];
  const issues = [...tree(), issue(5, 'To Do', { issuetype: SUBTASK, parent: under(2), labels: ['other'] }), issue(6, 'To Do', { issuetype: EPIC, labels: ['other'] })];
  const membersUnder = async (epics: 'run' | 'show' | 'hide') => {
    const source = adapter({ db: await seeded(issues), source: { tree: BOTH, filter, epics } });
    assert.equal(source.tree?.(), undefined, 'nothing listed yet');
    await source.listItems();
    return source.tree?.();
  };
  const site = 'https://acme.example/browse';
  const members = [
    { itemId: '10004', id: 'ABC-4', title: 'Issue 4', url: `${site}/ABC-4`, closed: true, reason: 'listing', status: 'Done' },
    { itemId: '10005', id: 'ABC-5', title: 'Issue 5', url: `${site}/ABC-5`, closed: false, reason: 'filter', status: 'To Do' },
  ];
  assert.deepEqual(await membersUnder('show'), { members, children: { 10001: ['10002'], 10002: ['10003', '10004', '10005'] } }, '6 is in no tree of a task');
  assert.deepEqual(await membersUnder('hide'), { members: [], children: {} });
});

// #1258: the rules a source's tree reads by come from its caller; ClickUp counts every pair, at any depth
const row = (nodeId: string, parentId: string | null, isDone = false): Pick<StoredSourceItem, 'item'> => ({
  item: {
    source: 'fake', nodeId, scope: 'p', key: nodeId, updatedAt: '2026-12-01T10:00:00.000Z', valuesSig: '', parentId, parentKey: null, parentTitle: null,
    contentId: null, data: { isDone },
  },
});

test('linksOf takes the pair rule and the closed rule from its caller, at any depth (#1258)', () => {
  const listing = [row('a', null), row('b', 'a'), row('c', 'b', true), row('d', 'gone'), row('e', 'e')];
  const links = linksOf(listing, () => true, ({ item }) => item.data.isDone === true);
  assert.deepEqual(links.get('a'), { children: ['b'], closedChildren: [] });
  assert.deepEqual(links.get('b'), { parent: 'a', children: ['c'], closedChildren: ['c'] });
  assert.deepEqual(links.get('c'), { parent: 'b', children: [], closedChildren: [] });
  assert.deepEqual(links.get('d'), { children: [], closedChildren: [] }, 'a parent with no row links nothing');
  assert.deepEqual(links.get('e'), { children: [], closedChildren: [] }, 'a task is never its own parent');
  const none = [...linksOf(listing, () => false, () => true).values()].filter((l) => l.parent !== undefined || l.children.length > 0);
  assert.deepEqual(none, [], 'a pair rule that counts nothing leaves every task a root');
});
