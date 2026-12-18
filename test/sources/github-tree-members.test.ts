import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openReadModel } from '../../src/read-model/db.js';
import type { ItemStore } from '../../src/read-model/items.js';
import { createGithubSource } from '../../src/sources/github.js';
import type { GhItemNode, GhMemberIssue } from '../../src/sources/github-queries.js';
import { MAX_MEMBER_IDS, MAX_MEMBER_ROUNDS, readMembers } from '../../src/sources/github-tree-members.js';
import type { Gql, SourceConfig } from '../../src/types.js';
import { fakeGql, fakeLog, GITHUB_ENTRY } from '../fakes.js';
import { itemNode, T1 } from '../read-model/fixtures.js';

// #1213: issue n is node I_<n>; on the Project its item is PVTI_<n>
const PROJECT = 'PVT_1';
const url = (n: number): string => `https://github.com/acme/r/issues/${n}`;
interface Shape { parent?: number; subs?: number[]; closed?: boolean; status?: string; archived?: boolean; off?: boolean; labels?: string[]; blockedBy?: number[] }
const subIssues = (subs: number[]) => ({ nodes: subs.map((s) => ({ id: `I_${s}`, number: s, state: 'OPEN' as const })) });
const listed = (n: number, { parent, subs = [], closed = false, status = 'Ready', labels = [], blockedBy = [] }: Shape = {}): GhItemNode => itemNode(n, status, T1, {
  state: closed ? 'CLOSED' : 'OPEN', parent: parent === undefined ? null : { id: `I_${parent}`, number: parent, title: `T${parent}` },
  subIssuesSummary: { total: subs.length }, subIssues: subIssues(subs), labels: { nodes: labels.map((name) => ({ name })) },
  blockedBy: { nodes: blockedBy.map((b) => ({ number: b, title: `T${b}`, state: 'OPEN', repository: { nameWithOwner: 'acme/r' } })) },
});
const off = (n: number, { parent, subs = [], closed = false, status = 'Done', archived = true, off: isOff = false }: Shape = {}): GhMemberIssue => ({
  id: `I_${n}`, number: n, title: `T${n}`, url: url(n), state: closed ? 'CLOSED' : 'OPEN', parent: parent === undefined ? null : { id: `I_${parent}` },
  subIssuesSummary: { total: subs.length }, subIssues: subIssues(subs),
  projectItems: { nodes: isOff ? [{ id: 'PVTI_other', isArchived: false, project: { id: 'PVT_other' } }] : [{ id: `PVTI_${n}`, isArchived: archived, project: { id: PROJECT }, fieldValueByName: { name: status } }] },
});
// A GitHub that holds `issues`: each call's ids, in order; an id in `refused` fails its whole call, as GitHub's does
function github(issues: GhMemberIssue[], refused: string[] = []): { gql: Gql; asked: string[][] } {
  const asked: string[][] = [];
  const gql: Gql = async (query) => {
    const ids = JSON.parse(/nodes\(ids: (\[[^\]]*\])\)/.exec(query)?.[1] ?? '[]') as string[];
    asked.push(ids);
    const bad = ids.find((id) => refused.includes(id));
    if (bad !== undefined) throw new Error(`Could not resolve to a node with the global id of '${bad}'`);
    return { nodes: ids.map((id) => issues.find((i) => i.id === id) ?? null) };
  };
  return { gql, asked };
}
const numbers = async (read: ReturnType<typeof readMembers>): Promise<(number | undefined)[]> => (await read).map((m) => m.node.content?.number);

test('readMembers goes round by round from what the listing names to an archived root and its archived children; a listing with nothing missing makes no call (#1213)', async () => {
  const { gql, asked } = github([off(1, { subs: [2, 3] }), off(3, { parent: 1, closed: true })]);
  assert.deepEqual(await numbers(readMembers(gql, [listed(2, { parent: 1 })], PROJECT)), [1, 3]);
  assert.deepEqual(asked, [['I_1'], ['I_3']], 'the listed 2 is never asked');
  const whole = github([]);
  assert.deepEqual(await readMembers(whole.gql, [listed(1, { subs: [2] }), listed(2, { parent: 1 })], PROJECT), []);
  assert.deepEqual(whole.asked, []);
});

test('readMembers stops at its caps, with one warning each (#1213)', async () => {
  const chain = Array.from({ length: 20 }, (_, i) => off(i + 1, { subs: [i + 2] }));
  const deep = fakeLog();
  const { gql, asked } = github(chain);
  await readMembers(gql, [listed(100, { subs: [1] })], PROJECT, deep.log);
  assert.equal(asked.length, MAX_MEMBER_ROUNDS);
  assert.equal(deep.lines.length, 1);
  const many = Array.from({ length: MAX_MEMBER_IDS + 50 }, (_, i) => i + 1);
  const wide = fakeLog();
  const flat = github(many.map((n) => off(n)));
  const nodes = many.map((n) => listed(1000 + n, { parent: n }));
  assert.equal((await readMembers(flat.gql, nodes, PROJECT, wide.log)).length, MAX_MEMBER_IDS);
  assert.deepEqual(flat.asked.map((ids) => ids.length), [100, 100, 100]);
  assert.equal(wide.lines.length, 1);
});

test('an id GitHub refuses loses itself alone, with one warning, and what the other rounds read stays (#1213)', async () => {
  const { log, lines } = fakeLog();
  const { gql } = github([off(1, { subs: [5] }), off(2), off(4)], ['I_3', 'I_5']);
  assert.deepEqual(await numbers(readMembers(gql, [listed(9, { subs: [1, 2, 3, 4] })], PROJECT, log)), [1, 2, 4], '5 is alone in the second round');
  assert.equal(lines.length, 1);
});

test('any other failure fails the read at its first call, never one call per id (#1213)', async () => {
  const errors = [
    new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }), new Error('github api: HTTP 502'), new Error('github api: HTTP 403'),
    new Error('gh: Bad credentials (HTTP 401)'), new Error('API rate limit exceeded'),
  ];
  for (const error of errors) {
    let calls = 0;
    const down: Gql = async () => { calls += 1; throw error; };
    await assert.rejects(readMembers(down, [listed(9, { subs: [1, 2, 3, 4] })], PROJECT), error);
    assert.equal(calls, 1, error.message);
  }
});

test('from an issue off the Project only issues on it are kept (#1213)', async () => {
  // the listed 2 has an umbrella, 1, off the Project; 1 also lists 3, archived on the Project, and 4, never on it
  const { gql } = github([off(1, { off: true, subs: [2, 3, 4] }), off(3, { parent: 1 }), off(4, { off: true, parent: 1 })]);
  assert.deepEqual(await numbers(readMembers(gql, [listed(2, { parent: 1 })], PROJECT)), [1, 3]);
});

type Entry = Extract<SourceConfig, { type: 'github' }>;
const FIELDS = { repositoryOwner: { projectV2: { id: PROJECT, field: { id: 'F', options: ['Ready', 'Later', 'Done'].map((name) => ({ id: name, name })) } } } };
const page = (nodes: GhItemNode[]) => ({ repositoryOwner: { projectV2: { items: { pageInfo: { hasNextPage: false }, nodes } } } });
const FREE = { issue: { blocking: { nodes: [] } } }; // an issue that blocks nothing, as the relations query answers it
async function source(responses: Record<string, unknown>, patch: Partial<Entry> = {}, items?: ItemStore) {
  const fake = fakeGql({ fields: FIELDS, relations: {}, ...responses });
  const { log, lines } = fakeLog();
  const adapter = createGithubSource({ ...GITHUB_ENTRY, filter: [], ...patch }, [{ column: 'Ready', by: 'fila' }], fake.gql, log, items);
  await adapter.resolveFields();
  const count = (): number => fake.calls.filter((c) => c.name === 'members').length;
  return { adapter, lines, count };
}

test('each member carries why it is no task: filtered out, dropped by a blocked rule, in an uncited Status, archived or off the Project (#1213)', async () => {
  const nodes = [
    listed(1, { subs: [2, 3, 4, 5, 6, 7], labels: ['hive'] }), listed(2, { parent: 1, labels: ['hive'] }), listed(3, { parent: 1 }),
    listed(4, { parent: 1, labels: ['hive'], blockedBy: [99] }), listed(5, { parent: 1, labels: ['hive'], status: 'Later', closed: true }),
  ];
  const { adapter } = await source(
    { items: page(nodes), relations: { i0: FREE, i1: FREE, i2: FREE }, members: { nodes: [off(6, { parent: 1, closed: true }), off(7, { parent: 1, off: true })] } },
    { epics: 'run', filter: [{ field: 'label', op: 'any', values: ['hive'] }, { field: 'blocked', op: 'none' }] },
  );
  const tasks = await adapter.listItems();
  // 1 waits for its open sub-issues, so the blocked rule drops it too: 2 alone is a task
  assert.deepEqual(tasks.map((t) => t.item.id), ['2']);
  const tree = adapter.tree?.();
  assert.deepEqual(tree?.members.map((m) => [m.id, m.reason, m.status, m.closed]).sort(), [
    ['1', 'filter', 'Ready', false], ['3', 'filter', 'Ready', false], ['4', 'filter', 'Ready', false], ['5', 'listing', 'Later', true],
    ['6', 'project', 'Done', true], ['7', 'project', undefined, false],
  ]);
  assert.deepEqual(tree?.children, { PVTI_1: ['PVTI_2', 'PVTI_3', 'PVTI_4', 'PVTI_5', 'PVTI_6', 'I_7'] });
});

test('an archived child never reaches a listed item\'s links; under show a member with sub-issues is an epic, under run none is (#1213)', async () => {
  const answers = { items: page([listed(1, { subs: [2, 3] }), listed(2, { parent: 1 })]), members: { nodes: [off(3, { parent: 1, subs: [2] })] } };
  for (const epics of ['show', 'run'] as const) {
    const { adapter } = await source(answers, { epics });
    const [epic, child] = (await adapter.listItems()).map((t) => t.item);
    assert.deepEqual([epic.children, epic.closedChildren, child.parent], [['PVTI_2'], undefined, 'PVTI_1']);
    assert.deepEqual(adapter.tree?.()?.members.map((m) => [m.itemId, m.epic]), [['PVTI_3', epics === 'show' ? true : undefined]]);
  }
});

test('hide reads no member and answers an empty tree; a tree of tasks alone answers one too (#1213)', async () => {
  const hiding = await source({ items: page([listed(1, { subs: [2, 3] }), listed(2, { parent: 1 })]) }, { epics: 'hide' });
  await hiding.adapter.listItems();
  assert.deepEqual([hiding.adapter.tree?.(), hiding.count()], [{ members: [], children: {} }, 0]);
  const whole = await source({ items: page([listed(1, { subs: [2] }), listed(2, { parent: 1 })]) });
  await whole.adapter.listItems();
  assert.deepEqual([whole.adapter.tree?.(), whole.count()], [{ members: [], children: {} }, 0]);
});

test('a probe-only poll reads no member and keeps the tree; a failed read keeps the last one, logs it and still lists the tasks (#1213)', async () => {
  const { db } = await openReadModel(':memory:');
  const store: ItemStore = { db, source: async () => 'github:ana', notify: () => undefined, refetch: async () => 'skipped' as const };
  const probe = (updatedAt: string) => ({ repositoryOwner: { projectV2: { updatedAt } } });
  const items = page([listed(1, { subs: [2, 3] }), listed(2, { parent: 1 })]);
  const { adapter, lines, count } = await source({ probe: [probe('S1'), probe('S1'), probe('S2')], items, members: [{ nodes: [off(3, { parent: 1, closed: true })] }] }, {}, store);
  const members = async (): Promise<unknown> => {
    assert.equal((await adapter.listItems()).length, 2);
    return adapter.tree?.()?.members.map((m) => m.id);
  };
  assert.deepEqual([await members(), count()], [['3'], 1], 'the first full read');
  assert.deepEqual([await members(), count()], [['3'], 1], 'the probe has not moved');
  assert.deepEqual([await members(), count()], [['3'], 2], 'the second full read: no answer is left, so it fails');
  assert.equal(lines.filter((l) => l.startsWith('WARN tree members not read')).length, 1);
});

test('before a first successful read there is no tree to answer, and the tasks list all the same (#1213)', async () => {
  const { adapter } = await source({ items: page([listed(1, { subs: [3] })]) }); // no members answer: the call is refused
  assert.equal((await adapter.listItems()).length, 1);
  assert.equal(adapter.tree?.(), undefined);
});
