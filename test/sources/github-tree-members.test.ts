import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GhItemNode, GhMemberIssue } from '../../src/sources/github-queries.js';
import { MAX_MEMBER_IDS, MAX_MEMBER_ROUNDS, readMembers } from '../../src/sources/github-tree-members.js';
import type { Gql } from '../../src/types.js';
import { fakeLog } from '../fakes.js';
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

test('one unreadable id loses itself alone; a round where every id is refused fails, and a network failure fails at its first call (#1213)', async () => {
  const { gql } = github([off(1), off(2), off(4)], ['I_3']);
  assert.deepEqual(await numbers(readMembers(gql, [listed(9, { subs: [1, 2, 3, 4] })], PROJECT)), [1, 2, 4]);
  await assert.rejects(readMembers(github([], ['I_1']).gql, [listed(9, { subs: [1] })], PROJECT), /Could not resolve/);
  let calls = 0;
  const down: Gql = async () => { calls += 1; throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }); };
  await assert.rejects(readMembers(down, [listed(9, { subs: [1, 2, 3, 4] })], PROJECT), /fetch failed/);
  assert.equal(calls, 1);
});

test('from an issue off the Project only issues on it are kept (#1213)', async () => {
  // the listed 2 has an umbrella, 1, off the Project; 1 also lists 3, archived on the Project, and 4, never on it
  const { gql } = github([off(1, { off: true, subs: [2, 3, 4] }), off(3, { parent: 1 }), off(4, { off: true, parent: 1 })]);
  assert.deepEqual(await numbers(readMembers(gql, [listed(2, { parent: 1 })], PROJECT)), [1, 3]);
});
