import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resultOf } from '../src/activities.js';
import { documentProblem, isRead, renderDocument } from '../src/documents.js';
import { describeEvent } from '../src/log.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { State, Task, Worker } from '../src/types.js';
import { activityIdOf, withWork } from './fixtures/work.js';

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

test('document replaces its kind in the live record and leaves the other keys, the worker and the state it read (#1262)', () => {
  const snapshot = structuredClone(before);
  const { state, effects } = reduce(before, { type: 'document', ptyId: 'r1', kind: 'design', text: 'new' });
  assert.deepEqual(resultOf(state, 'item1'), { spec: 'docs/s.md', design: 'new' });
  assert.deepEqual([state.workers, effects], [before.workers, []]);
  assert.deepEqual(before, snapshot);
  assert.equal(reduce(before, { type: 'document', ptyId: 'ghost', kind: 'design', text: 'new' }).state, before, 'an unknown worker changes nothing');
});

test('the log names a document\'s kind, never its text (#1262)', () => {
  assert.equal(describeEvent({ type: 'document', ptyId: 'r1', kind: 'design', text: 'secret' }), 'document pty=r1 design');
});
