import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentsOf, resultOf } from '../src/activities.js';
import { documentProblem, isRead, KIND_NAMES, renderDocument } from '../src/documents.js';
import { describeEvent } from '../src/log.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { loadRecord } from '../src/state-guards.js';
import { DOCUMENT_KINDS, type State, type Task, type Worker } from '../src/types.js';
import { MESSAGES } from '../src/ui/i18n.js';
import { activityIdOf, withKeptRecord, withWork } from './fixtures/work.js';

// #1262: the one format of a brief and of a handoff, and the event that records one

const ITEM = { id: '12', title: 'Copy  the\nhandoff', source: 'board' };
const BRIEF = { goal: 'Show it.', in: ['the card'], out: [], decisions: [{ decision: 'one card', source: 'user' }], open: [], references: ['docs/a.md'] };
const HANDOFF = { changed: [{ path: 'docs/a.hv.html', what: 'the card' }], decisions: [{ decision: 'one card', why: 'the user asked' }], open: ['the empty state'], verified: 'seen in a browser' };

test('a brief renders its headings in order, an empty list as none, and the title on one line with the id (#1262)', () => {
  assert.equal(renderDocument('designBrief', BRIEF, ITEM), [
    '## Design brief: Copy the handoff (#12)', '',
    '### Goal', '', 'Show it.', '',
    '### In', '', '- the card', '',
    '### Out', '', 'none', '',
    '### Decisions', '', '- one card (user)', '',
    '### Open points', '', 'none', '',
    '### References', '', '- docs/a.md', '',
  ].join('\n'));
});

test('a handoff renders its own headings, then its sections; a task created in the Hive has no id, and a text of several lines stays in its item (#1262)', () => {
  const sections = [{ heading: 'Screens\nhere', text: 'docs/a.hv.html' }];
  assert.equal(renderDocument('systemDesign', { ...HANDOFF, open: ['first\nsecond'], sections }, { id: 'HIVE-1', title: 'Local' }), [
    '## System design handoff: Local', '',
    '### What changed', '', '- `docs/a.hv.html`: the card', '',
    '### Decisions', '', '- one card: the user asked', '',
    '### Open', '', '- first\n  second', '',
    '### How it was verified', '', 'seen in a browser', '',
    '### Screens here', '', 'docs/a.hv.html', '',
  ].join('\n'));
  assert.match(renderDocument('handoff', HANDOFF, ITEM), /^## Handoff: /);
  assert.match(renderDocument('design', HANDOFF, ITEM), /^## Design handoff: /);
  assert.match(renderDocument('brief', BRIEF, ITEM), /^## Brief: /);
});

test('a write is refused naming what it misses, or what belongs to the other family; a kind alone is a read (#1262)', () => {
  assert.equal(isRead({}), true);
  assert.equal(isRead({ sections: [] }), false);
  assert.equal(documentProblem('brief', BRIEF), undefined);
  assert.equal(documentProblem('design', HANDOFF), undefined);
  assert.equal(documentProblem('design', { open: [] }), 'design is missing: changed, decisions, verified');
  assert.equal(documentProblem('brief', { ...BRIEF, goal: '  ' }), 'brief is missing: goal');
  assert.equal(documentProblem('brief', { ...BRIEF, verified: 'x', changed: [] }), 'brief does not take: changed, verified');
  assert.equal(documentProblem('brief', { ...BRIEF, decisions: [{ decision: 'a', why: 'b' }] }), 'brief is missing: decisions[].source');
  assert.equal(documentProblem('handoff', { ...HANDOFF, decisions: [{ decision: 'a', source: 'user' }] }), 'handoff is missing: decisions[].why');
});

const TASK: Task = { item: { itemId: 'item1', id: '1', title: 'Task 1', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const worker: Worker = { id: 'w1', runId: 'r1', status: 'working', activityId: activityIdOf('item1') };
const before: State = { ...withWork({ ...initialState(1), tasks: [TASK] }, 'item1', {}, { result: { spec: 'docs/s.md', design: 'old' } }), workers: [worker] };

const AT = '2026-12-24T10:00:00.000Z';
const EARLIER = '2026-12-23T10:00:00.000Z';
const writesOf = (state: State) => state.activityRecords.map((r) => r.documents);

test('document replaces its kind in the live record and leaves the other keys, the worker and the state it read (#1262)', () => {
  const snapshot = structuredClone(before);
  const { state, effects } = reduce(before, { type: 'document', ptyId: 'r1', kind: 'design', text: 'new', at: AT });
  assert.deepEqual(resultOf(state, 'item1'), { spec: 'docs/s.md', design: 'new' });
  assert.deepEqual([state.workers, effects], [before.workers, []]);
  assert.deepEqual(before, snapshot);
  assert.equal(reduce(before, { type: 'document', ptyId: 'ghost', kind: 'design', text: 'new', at: AT }).state, before, 'an unknown worker changes nothing');
});

test('document keeps the stage and the time of its write: the worker\'s stage, else the task\'s (#1315)', () => {
  const free = reduce(before, { type: 'document', ptyId: 'r1', kind: 'design', text: 'new', at: AT }).state;
  assert.deepEqual(writesOf(free), [{ design: { stage: 'dev', at: AT } }], 'a free session\'s worker has no stage');
  const staged: State = { ...before, workers: [{ ...worker, stage: 'spec' }] };
  assert.deepEqual(writesOf(reduce(staged, { type: 'document', ptyId: 'r1', kind: 'design', text: 'new', at: AT }).state), [{ design: { stage: 'spec', at: AT } }]);
});

test('hive_done over a document\'s key drops its stage and time, and leaves the other kinds\' alone (#1315)', () => {
  const design = reduce(before, { type: 'document', ptyId: 'r1', kind: 'design', text: 'new', at: AT }).state;
  const both = reduce(design, { type: 'document', ptyId: 'r1', kind: 'brief', text: 'why', at: AT }).state;
  const ended = reduce(both, { type: 'done', ptyId: 'r1', result: { design: 'by hand' } }).state;
  assert.deepEqual(writesOf(ended), [{ brief: { stage: 'dev', at: AT } }]);
  assert.deepEqual(documentsOf(ended, 'item1'), [{ kind: 'brief', text: 'why', stage: 'dev', at: AT, copy: {} }, { kind: 'design', text: 'by hand', copy: {} }]);
});

test('documentsOf lists the written kinds in order, each with the stage and time of the record that gave its text (#1315)', () => {
  const none = { ...initialState(1), tasks: [TASK] };
  assert.deepEqual(documentsOf(none, 'item1'), []);
  assert.deepEqual(documentsOf(withWork(none, 'item1', {}, { result: { brief: '  ', design: 7, spec: 'docs/s.md' } }), 'item1'), [], 'a blank or a non-text value is no document');
  const old = withKeptRecord(none, 'item1', 'old', {
    result: { handoff: 'h', design: 'old', brief: 'b' }, documents: { design: { stage: 'ui', at: EARLIER }, brief: { stage: 'spec', at: EARLIER } }, copies: { brief: { commentId: 'c1' } },
  });
  const state = withWork(old, 'item1', {}, { result: { design: 'new' } });
  assert.deepEqual(documentsOf(state, 'item1'), [
    { kind: 'brief', text: 'b', stage: 'spec', at: EARLIER, copy: { commentId: 'c1' } },
    { kind: 'design', text: 'new', copy: {} }, // the newer record gave the text, and it knows no stage
    { kind: 'handoff', text: 'h', copy: {} },
  ]);
});

test('documents survive a save and a boot; a malformed entry is dropped alone (#1315)', () => {
  const load = (documents: unknown) => loadRecord({ id: 'r', taskIds: ['item1'], sessions: [], documents });
  assert.deepEqual(load({ design: { stage: 'ui', at: AT }, brief: { stage: 7, at: AT }, handoff: { stage: '', at: AT }, systemDesign: { stage: 'ui', at: 'never' }, designBrief: 'x', plan: { at: AT } })?.documents,
    { design: { stage: 'ui', at: AT }, brief: { at: AT }, handoff: { at: AT } });
  for (const documents of [[], 'x', { plan: { at: AT } }]) assert.equal(Object.hasOwn(load(documents) ?? {}, 'documents'), false);
});

test('the log names a document\'s kind, never its text (#1262)', () => {
  assert.equal(describeEvent({ type: 'document', ptyId: 'r1', kind: 'design', text: 'secret', at: AT }), 'document pty=r1 design');
});

test('the details name each kind as its document\'s title does, in lowercase (#1315)', () => {
  for (const kind of DOCUMENT_KINDS) assert.equal(MESSAGES.en[`document.${kind}`], KIND_NAMES[kind].toLowerCase());
});
