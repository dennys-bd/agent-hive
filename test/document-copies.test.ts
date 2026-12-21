import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyOf } from '../src/activities.js';
import { describeEvent } from '../src/log.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { loadRecord } from '../src/state-guards.js';
import { isCopiedKind, type State, type Task } from '../src/types.js';
import { withKeptRecord, withWork } from './fixtures/work.js';

// #1262: what the state keeps of a document's copy on the task's item

const ID = 'board:1';
const AT = '2026-12-20T10:00:00.000Z';
// The task is in the State: reduce prunes the records of one that is not
const task = { item: { itemId: ID, id: '1', title: 'T', body: '', url: 'u', source: 'board' }, stage: 'dev', auto: true } as Task;
const start: State = { ...initialState(1), tasks: [task] };
const base: State = withWork(withKeptRecord(start, ID, 'old', { copies: { design: { commentId: 'c1', failedAt: AT } } }), ID);

test('a copy made, failed and closed is written to the live record; the comment is found over all of them, newest first (#1262)', () => {
  const snapshot = structuredClone(base);
  assert.deepEqual(copyOf(base, ID, 'design'), { commentId: 'c1', failedAt: AT });
  const failed = reduce(base, { type: 'documentCopyFailed', taskId: ID, kind: 'brief', at: AT });
  assert.deepEqual([copyOf(failed.state, ID, 'brief'), failed.effects], [{ failedAt: AT }, []]);
  assert.deepEqual(copyOf(reduce(failed.state, { type: 'documentCopyDismissed', taskId: ID, kind: 'brief' }).state, ID, 'brief'), {});
  const copied = reduce(base, { type: 'documentCopied', taskId: ID, kind: 'design', commentId: 'c2' }).state;
  assert.deepEqual(copyOf(copied, ID, 'design'), { commentId: 'c2' }, 'a failure an older activity kept goes with it');
  assert.deepEqual(copied.activityRecords.map((r) => r.copies?.design), [{ commentId: 'c1' }, { commentId: 'c2' }]);
  assert.deepEqual(base, snapshot);
});

test('a failure keeps the known comment, with no live activity it goes to the newest record, and a task with no record changes nothing (#1262)', () => {
  const kept = withKeptRecord(start, ID, 'old', { copies: { design: { commentId: 'c1' } } });
  assert.deepEqual(copyOf(reduce(kept, { type: 'documentCopyFailed', taskId: ID, kind: 'design', at: AT }).state, ID, 'design'), { commentId: 'c1', failedAt: AT });
  const empty = initialState(1);
  assert.equal(reduce(empty, { type: 'documentCopied', taskId: ID, kind: 'design', commentId: 'c' }).state, empty);
});

test('copies survive a save and a boot; a malformed entry is dropped alone (#1262)', () => {
  const copies = { design: { commentId: 'c1', failedAt: AT }, brief: { failedAt: 'never' }, handoff: { commentId: 'c2' }, systemDesign: 'x', designBrief: { commentId: 7 } };
  assert.deepEqual(loadRecord({ id: 'r', taskIds: [ID], sessions: [], copies })?.copies, { design: { commentId: 'c1', failedAt: AT } });
  assert.equal(Object.hasOwn(loadRecord({ id: 'r', taskIds: [ID], sessions: [], copies: [] }) ?? {}, 'copies'), false);
});

test('the session handoff is never a copied kind, and the log names the task and the kind only (#1262)', () => {
  assert.deepEqual(['brief', 'designBrief', 'design', 'systemDesign', 'handoff', 'x', 7].map(isCopiedKind), [true, true, true, true, false, false, false]);
  assert.equal(describeEvent({ type: 'documentCopied', taskId: ID, kind: 'design', commentId: 'c' }), 'documentCopied #board:1 design');
  assert.equal(describeEvent({ type: 'documentCopyFailed', taskId: ID, kind: 'design', at: AT }), 'documentCopyFailed #board:1 design');
  assert.equal(describeEvent({ type: 'documentCopyDismissed', taskId: ID, kind: 'design' }), 'documentCopyDismissed #board:1 design');
});
