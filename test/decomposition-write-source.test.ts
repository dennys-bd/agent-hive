import { test } from 'node:test';
import assert from 'node:assert/strict';
import { designComment, designLink, issueBody, parseDecomposition } from '../src/decomposition.js';
import {
  blocksOf, NO_BLOCKING_TYPE_MESSAGE, ownIdOf, qualifierOf, sourceRefusal, tooDeepMessage, unqualified, type WriteSource, writeSourceDecomposition, writesOwnSource,
} from '../src/decomposition-write-source.js';
import { CreateRefusedError } from '../src/source-create.js';
import type { BlockerChange, Decomposition } from '../src/types.js';
import { EXAMPLE } from './fixtures/decomposition.js';
import { CLICKUP_ENTRY, GITHUB_ENTRY, JIRA_ENTRY } from './fakes.js';

// The write of a decomposition into its goal's own source (#832), over a fake Source: the Jira adapter's own calls are tested in
// test/sources/jira*.test.ts.

const GOAL = { itemId: 'tickets:10001', key: 'ABC-1' };
const ADDRESS = 'https://github.com/acme/docs/blob/main/decomposition.md';
const LABELLED = EXAMPLE.replace('# Site for XPTO\n', '# Site for XPTO\nLabel: decomposed\n');
// One level under the goal, 2 blocked by 1, no design
const FLAT = [
  '# Site', 'A site.', '',
  '## 1 Home page', '### Scope', 'In: the landing page. Out: the form.', '', '### Acceptance criteria', '- the home page renders', '',
  '## 2 Contact page', '### Scope', 'In: the form. Out: other pages.', '', '### Acceptance criteria', '- the form submits', '', 'Blocked by: 1',
].join('\n');

function example(text: string): Decomposition {
  const { decomposition } = parseDecomposition(text);
  assert.ok(decomposition);
  return decomposition;
}

type Fields = Parameters<WriteSource['create']>[0];
interface FakeOptions { depth?: number; depthError?: Error; start?: number; fail?: { at: number; error: Error } }
// Issues numbered from start + 1 (id 10000 + n, key ABC-n), as the adapter answers them namespaced; item answers any issue by its URL
function fakeSource({ depth = 2, depthError, start = 100, fail }: FakeOptions = {}) {
  const calls: string[] = [];
  const made: Fields[] = [];
  const related: [string, BlockerChange][] = [];
  const comments: string[] = [];
  let n = start;
  const source: WriteSource = {
    item: async (itemId) => {
      calls.push(`item ${itemId}`);
      const k = Number(ownIdOf(itemId)) - 10000;
      return { reason: 'listing', entry: { column: 'To Do', item: { itemId, id: `ABC-${k}`, title: '', body: '', url: `https://acme.example/browse/ABC-${k}` } } };
    },
    createDepth: async (itemId) => {
      calls.push(`createDepth ${itemId}`);
      if (depthError !== undefined) throw depthError;
      return depth;
    },
    comment: async (itemId, body) => { calls.push(`comment ${itemId}`); comments.push(body); },
    create: async (fields) => {
      n += 1;
      if (fail?.at === n) throw fail.error;
      calls.push(`create ${fields.title}`);
      made.push(fields);
      return { itemId: `tickets:${10000 + n}`, ref: { id: `ABC-${n}`, url: `https://acme.example/browse/ABC-${n}` } };
    },
    relate: async (itemId, change) => {
      calls.push(`relate ${itemId}`);
      related.push([itemId, change]);
      return { blockers: { blockedBy: [], blocking: [] } };
    },
  };
  return { source, calls, made, related, comments };
}

function recorder() {
  const steps: [string, string][] = [];
  return { steps, record: async (id: string, value: string) => { steps.push([id, value]); } };
}

const TARGET = { goal: GOAL, column: 'To Do', address: ADDRESS };

test('a two-level file under an epic goal creates the first level under the goal and the second under those, in file order, each with its body and the label and no issueType (#832)', async () => {
  const d = example(LABELLED);
  const fake = fakeSource();
  const { steps, record } = recorder();
  assert.deepEqual(await writeSourceDecomposition({ source: fake.source, record }, d, TARGET, {}), { root: '10001' });
  assert.deepEqual(steps, [['design', '10001'], ['1', '10101'], ['1.1', '10102'], ['1.2', '10103'], ['2', '10104'], ['2.1', '10105'], ['2.2', '10106']]);
  assert.deepEqual(fake.made.map((f) => [f.title, f.parent]), [
    ['Backend', 'tickets:10001'], ['Submissions table', 'tickets:10101'], ['Contact API', 'tickets:10101'],
    ['Pages', 'tickets:10001'], ['Contact page', 'tickets:10104'], ['Home page', 'tickets:10104'],
  ]);
  const node = d.nodes[1];
  assert.ok(node);
  assert.deepEqual(fake.made[1], {
    title: 'Submissions table', body: issueBody(node, { parent: 'ABC-101', design: designLink(d, node, ADDRESS) }), column: 'To Do', labels: ['decomposed'], parent: 'tickets:10101',
  });
  assert.equal(fake.made.some((f) => 'issueType' in f), false);
  assert.equal(fake.calls.some((c) => c.startsWith('item ')), false, 'every key is known within one press');
});

test('a one-level file under a standard goal creates each node under the goal, and with no address no Design: line (#832)', async () => {
  const fake = fakeSource({ depth: 1 });
  const { record } = recorder();
  assert.deepEqual(await writeSourceDecomposition({ source: fake.source, record }, example(FLAT), { goal: GOAL, column: 'To Do' }, {}), { root: '10001' });
  assert.deepEqual(fake.made.map((f) => f.parent), ['tickets:10001', 'tickets:10001']);
  assert.ok(fake.made.every((f) => /^Parent: ABC-1$/m.test(f.body ?? '') && !/^Design:/m.test(f.body ?? '')));
});

test('a file too deep, a subtask goal and a goal above the epic are refused 409 before any write, naming the node or the goal (#832)', async () => {
  const deep = fakeSource({ depth: 1 });
  assert.deepEqual(await sourceRefusal(deep.source, example(EXAMPLE), GOAL, true), { status: 409, message: tooDeepMessage('1.1', 'ABC-1', 1) });
  const subtask = fakeSource({ depth: 0 });
  assert.deepEqual(await sourceRefusal(subtask.source, example(FLAT), GOAL, true), { status: 409, message: 'node 1 is too deep for ABC-1: it takes 0 levels of issues under it' });
  const above = fakeSource({ depthError: new CreateRefusedError('ABC-1 is at hierarchy level 2: the Hive creates nothing under it') });
  assert.deepEqual(await sourceRefusal(above.source, example(FLAT), GOAL, true), { status: 409, message: 'ABC-1 is at hierarchy level 2: the Hive creates nothing under it' });
  for (const { calls } of [deep, subtask, above]) assert.deepEqual(calls, ['createDepth tickets:10001']);
  assert.equal(await sourceRefusal(fakeSource().source, example(EXAMPLE), GOAL, true), undefined);
});

test('a file with blockers on a source with no blocking type is refused before any call (#832)', async () => {
  const fake = fakeSource();
  assert.deepEqual(await sourceRefusal(fake.source, example(EXAMPLE), GOAL, false), { status: 409, message: NO_BLOCKING_TYPE_MESSAGE });
  assert.deepEqual(fake.calls, []);
});

test('every Blocked by is one relate add with the blocker\'s key on the blocked issue, in file order; a retry with every issue recorded replays them and creates nothing (#832)', async () => {
  const fake = fakeSource();
  await writeSourceDecomposition({ source: fake.source, record: recorder().record }, example(EXAMPLE), TARGET, {});
  const add = (ref: string): BlockerChange => ({ action: 'add', kind: 'blockedBy', ref });
  assert.deepEqual(fake.related, [['tickets:10103', add('ABC-102')], ['tickets:10104', add('ABC-101')], ['tickets:10105', add('ABC-103')]]);
  const all = { design: '10001', '1': '10101', '1.1': '10102', '1.2': '10103', '2': '10104', '2.1': '10105', '2.2': '10106' };
  const again = fakeSource();
  const { steps, record } = recorder();
  assert.deepEqual(await writeSourceDecomposition({ source: again.source, record }, example(EXAMPLE), TARGET, all), { root: '10001' });
  assert.deepEqual([again.made, steps, again.comments], [[], [], []]);
  assert.deepEqual(again.related, fake.related, 'relate reads before it writes, so a link already there is done');
});

test('the design comment is posted once on the goal and recorded, skipped on a retry, and a file with no design gets none (#832)', async () => {
  const d = example(EXAMPLE);
  const first = fakeSource();
  const { steps, record } = recorder();
  await writeSourceDecomposition({ source: first.source, record }, d, TARGET, {});
  assert.deepEqual([first.calls[0], first.comments, steps[0]], ['comment tickets:10001', [designComment(d)], ['design', '10001']]);
  const retry = fakeSource({ start: 106 });
  await writeSourceDecomposition({ source: retry.source, record: recorder().record }, d, TARGET, { design: '10001' });
  assert.deepEqual(retry.comments, []);
  const flat = fakeSource({ depth: 1 });
  await writeSourceDecomposition({ source: flat.source, record: recorder().record }, example(FLAT), TARGET, {});
  assert.deepEqual(flat.comments, []);
});

test('a failure on the third create answers 502 with what was created, and a retry with the first two recorded creates only the rest; a refusal answers 400 (#832)', async () => {
  const failing = fakeSource({ fail: { at: 103, error: new Error('jira api: HTTP 500') } });
  const first = recorder();
  assert.deepEqual(await writeSourceDecomposition({ source: failing.source, record: first.record }, example(EXAMPLE), TARGET, {}), { error: 'created 2 of 6 issues; jira api: HTTP 500', status: 502 });
  assert.deepEqual(first.steps, [['design', '10001'], ['1', '10101'], ['1.1', '10102']]);
  const retry = fakeSource({ start: 102 });
  const second = recorder();
  const recorded = { design: '10001', '1': '10101', '1.1': '10102' };
  assert.deepEqual(await writeSourceDecomposition({ source: retry.source, record: second.record }, example(EXAMPLE), TARGET, recorded), { root: '10001' });
  assert.deepEqual(retry.made.map((f) => f.title), ['Contact API', 'Pages', 'Contact page', 'Home page']);
  assert.match(retry.made[0]?.body ?? '', /^Parent: ABC-101$/m, 'the recorded parent\'s key, read from the source');
  assert.deepEqual(retry.calls.filter((c) => c.startsWith('item ')), ['item tickets:10101', 'item tickets:10102']);
  const refused = fakeSource({ fail: { at: 101, error: new CreateRefusedError('the source\'s issueType issue type "Story" is not one of ABC\'s: Epic') } });
  const answer = await writeSourceDecomposition({ source: refused.source, record: recorder().record }, example(EXAMPLE), TARGET, { design: '10001' });
  assert.deepEqual(answer, { error: 'created 0 of 6 issues; the source\'s issueType issue type "Story" is not one of ABC\'s: Epic', status: 400 });
});

const CU_GOAL = { itemId: 'sprint:86a1', key: 'CU-86a1' };

// A ClickUp-like source (#1260): alphanumeric ids (86b1, 86b2…) shown as CU-<id>, as clickup-create.ts answers them; item answers any task
// by its shown id and keeps which it was asked for
function clickupSource(depth = 7, qualifier = '') {
  const made: Fields[] = [];
  const related: [string, BlockerChange][] = [];
  const comments: string[] = [];
  const items: string[] = [];
  let n = 0;
  const source: WriteSource = {
    item: async (itemId) => {
      items.push(itemId);
      const own = ownIdOf(itemId);
      return { reason: 'listing', entry: { column: 'to do', item: { itemId, id: `${qualifier}CU-${own}`, title: '', body: '', url: `https://app.clickup.com/t/${own}` } } };
    },
    createDepth: async () => depth,
    comment: async (_itemId, body) => { comments.push(body); },
    create: async (fields) => {
      n += 1;
      made.push(fields);
      return { itemId: `sprint:86b${n}`, ref: { id: `CU-86b${n}`, url: `https://app.clickup.com/t/86b${n}` } };
    },
    relate: async (itemId, change) => { related.push([itemId, change]); return { blockers: { blockedBy: [], blocking: [] } }; },
  };
  return { source, made, related, comments, items };
}

const blockedBy = (ref: string): BlockerChange => ({ action: 'add', kind: 'blockedBy', ref });

test('a ClickUp goal\'s two-level file creates each node as a subtask under its parent\'s task, in file order, with the label as a tag; blockers are dependencies on shown ids and each own id is recorded as text (#1260)', async () => {
  const d = example(LABELLED);
  const fake = clickupSource();
  const { steps, record } = recorder();
  assert.deepEqual(await writeSourceDecomposition({ source: fake.source, record }, d, { goal: CU_GOAL, column: 'to do', address: ADDRESS }, {}), { root: '86a1' });
  assert.deepEqual(steps, [['design', '86a1'], ['1', '86b1'], ['1.1', '86b2'], ['1.2', '86b3'], ['2', '86b4'], ['2.1', '86b5'], ['2.2', '86b6']]);
  assert.deepEqual(fake.made.map((f) => f.parent), ['sprint:86a1', 'sprint:86b1', 'sprint:86b1', 'sprint:86a1', 'sprint:86b4', 'sprint:86b4']);
  assert.ok(fake.made.every((f) => f.labels.length === 1 && f.labels[0] === 'decomposed'));
  assert.match(fake.made[0]?.body ?? '', /^Parent: CU-86a1$/m);
  assert.match(fake.made[1]?.body ?? '', /^Parent: CU-86b1$/m);
  assert.deepEqual(fake.comments, [designComment(d)]);
  assert.deepEqual(fake.related, [['sprint:86b3', blockedBy('CU-86b2')], ['sprint:86b4', blockedBy('CU-86b1')], ['sprint:86b5', blockedBy('CU-86b3')]]);
  assert.deepEqual(fake.items, [], 'every shown id is known within one press');
});

test('a ClickUp write resumed from text records creates no task twice and names an earlier task by its shown id, read from the source (#1260)', async () => {
  const fake = clickupSource();
  const { steps, record } = recorder();
  const recorded = { design: '86a1', '1': '86x1', '1.1': '86x2' };
  assert.deepEqual(await writeSourceDecomposition({ source: fake.source, record }, example(EXAMPLE), { goal: CU_GOAL, column: 'to do' }, recorded), { root: '86a1' });
  assert.deepEqual(fake.made.map((f) => f.title), ['Contact API', 'Pages', 'Contact page', 'Home page']);
  assert.deepEqual([fake.made[0]?.parent, steps.map(([id]) => id), fake.comments], ['sprint:86x1', ['1.2', '2', '2.1', '2.2'], []]);
  assert.match(fake.made[0]?.body ?? '', /^Parent: CU-86x1$/m, 'the shown id, never the bare id a URL ends in');
  assert.deepEqual(fake.related, [['sprint:86b1', blockedBy('CU-86x2')], ['sprint:86b2', blockedBy('CU-86x1')], ['sprint:86b3', blockedBy('CU-86b1')]]);
  assert.deepEqual(fake.items, ['sprint:86x1', 'sprint:86x2']);
});

test('a ClickUp goal with one level left refuses a two-level file before any write, naming the first node too deep (#1260)', async () => {
  const fake = clickupSource(1);
  assert.deepEqual(await sourceRefusal(fake.source, example(EXAMPLE), CU_GOAL, true), { status: 409, message: tooDeepMessage('1.1', 'CU-86a1', 1) });
  assert.deepEqual([fake.made, fake.comments, fake.related], [[], [], []]);
});

test('writesOwnSource takes Jira and ClickUp; blocksOf is Jira\'s blocking link types and always true for ClickUp; ownIdOf drops the source\'s name (#1260)', () => {
  assert.deepEqual([JIRA_ENTRY, CLICKUP_ENTRY, GITHUB_ENTRY, undefined].map((e) => writesOwnSource(e)), [true, true, false, false]);
  assert.deepEqual([JIRA_ENTRY, { ...JIRA_ENTRY, blockingLinkTypes: [] }, CLICKUP_ENTRY, GITHUB_ENTRY, undefined].map((e) => blocksOf(e)), [true, false, true, false, false]);
  assert.deepEqual([ownIdOf('sprint:86a1'), ownIdOf('tickets:10001')], ['86a1', '10001']);
});

test('under qualifyId a resumed write strips the shown prefix: an earlier task is named by the key its source takes back (#1260)', async () => {
  const fake = clickupSource(7, 'SP-');
  const recorded = { design: '86a1', '1': '86x1', '1.1': '86x2' };
  await writeSourceDecomposition({ source: fake.source, record: recorder().record }, example(EXAMPLE), { goal: CU_GOAL, column: 'to do', qualifier: 'SP-' }, recorded);
  assert.match(fake.made[0]?.body ?? '', /^Parent: CU-86x1$/m);
  assert.deepEqual(fake.related.slice(0, 2), [['sprint:86b1', blockedBy('CU-86x2')], ['sprint:86b2', blockedBy('CU-86x1')]]);
});

test('qualifierOf is the prefix Item.id carries under qualifyId, and unqualified strips only that (#1260)', () => {
  assert.deepEqual([qualifierOf(JIRA_ENTRY), qualifierOf({ ...JIRA_ENTRY, qualifyId: true }), qualifierOf({ ...JIRA_ENTRY, qualifyId: true, prefix: 'TIX' }), qualifierOf(undefined)], [undefined, 'tickets-', 'TIX-', undefined]);
  assert.deepEqual([unqualified('TIX-ABC-1', 'TIX-'), unqualified('ABC-1', 'TIX-'), unqualified('TIX-ABC-1', undefined)], ['ABC-1', 'ABC-1', 'TIX-ABC-1']);
});
