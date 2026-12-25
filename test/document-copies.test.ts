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
const URL_1 = 'https://github.com/o/r/issues/1#issuecomment-1';
const URL_2 = 'https://github.com/o/r/issues/1#issuecomment-2';
const LATER = '2026-12-20T11:00:00.000Z';
const base: State = withWork(withKeptRecord(start, ID, 'old', { copies: { design: { commentId: 'c1', url: URL_1, failedAt: AT } } }), ID);

test('a copy made or failed is written to the live record; the comment and its link are found over all of them, newest first (#1262, #1315)', () => {
  const snapshot = structuredClone(base);
  assert.deepEqual(copyOf(base, ID, 'design'), { commentId: 'c1', url: URL_1, failedAt: AT });
  const failed = reduce(base, { type: 'documentCopyFailed', taskId: ID, kind: 'brief', at: AT });
  assert.deepEqual([copyOf(failed.state, ID, 'brief'), failed.effects], [{ failedAt: AT }, []]);
  const copied = reduce(base, { type: 'documentCopied', taskId: ID, kind: 'design', commentId: 'c2', url: URL_2 }).state;
  assert.deepEqual(copyOf(copied, ID, 'design'), { commentId: 'c2', url: URL_2 }, 'a failure an older activity kept goes with it');
  assert.deepEqual(copied.activityRecords.map((r) => r.copies?.design), [{ commentId: 'c1', url: URL_1 }, { commentId: 'c2', url: URL_2 }]);
  assert.deepEqual(base, snapshot);
});

test('a link is never read beside another entry\'s comment (#1315)', () => {
  const state = withWork(withKeptRecord(start, ID, 'old', { copies: { design: { commentId: 'c1', url: URL_1 } } }), ID, {}, { copies: { design: { commentId: 'c2' } } });
  assert.deepEqual(copyOf(state, ID, 'design'), { commentId: 'c2' });
});

test('closing a failure marks it where it is and keeps it; a new failure has no mark, and a clear or a working copy removes both (#1315)', () => {
  const closed = reduce(base, { type: 'documentCopyDismissed', taskId: ID, kind: 'design' }).state;
  assert.deepEqual(copyOf(closed, ID, 'design'), { commentId: 'c1', url: URL_1, failedAt: AT, isDismissed: true });
  assert.deepEqual(closed.activityRecords.map((r) => r.copies?.design), [{ commentId: 'c1', url: URL_1, failedAt: AT, isDismissed: true }, undefined], 'an older record holds it');
  const again = reduce(closed, { type: 'documentCopyFailed', taskId: ID, kind: 'design', at: LATER }).state;
  assert.deepEqual(copyOf(again, ID, 'design'), { commentId: 'c1', url: URL_1, failedAt: LATER });
  assert.deepEqual(copyOf(reduce(closed, { type: 'documentCopyCleared', taskId: ID, kind: 'design' }).state, ID, 'design'), { commentId: 'c1', url: URL_1 });
  assert.deepEqual(copyOf(reduce(closed, { type: 'documentCopied', taskId: ID, kind: 'design', commentId: 'c1', url: URL_1 }).state, ID, 'design'), { commentId: 'c1', url: URL_1 });
  assert.deepEqual(reduce(base, { type: 'documentCopyDismissed', taskId: ID, kind: 'brief' }).state, base, 'nothing to mark');
});

test('a failure keeps the known comment, with no live activity it goes to the newest record, and a task with no record changes nothing (#1262)', () => {
  const kept = withKeptRecord(start, ID, 'old', { copies: { design: { commentId: 'c1', url: URL_1 } } });
  assert.deepEqual(copyOf(reduce(kept, { type: 'documentCopyFailed', taskId: ID, kind: 'design', at: AT }).state, ID, 'design'), { commentId: 'c1', url: URL_1, failedAt: AT });
  const empty = initialState(1);
  assert.equal(reduce(empty, { type: 'documentCopied', taskId: ID, kind: 'design', commentId: 'c', url: URL_1 }).state, empty);
});

test('copies survive a save and a boot; a malformed entry is dropped alone (#1262)', () => {
  const load = (copies: unknown) => loadRecord({ id: 'r', taskIds: [ID], sessions: [], copies });
  const design = { commentId: 'c1', url: URL_1, failedAt: AT, isDismissed: true };
  assert.deepEqual(load({ design, brief: { failedAt: 'never' }, handoff: { commentId: 'c2' }, systemDesign: 'x', designBrief: { commentId: 7 } })?.copies, { design });
  assert.equal(Object.hasOwn(load([]) ?? {}, 'copies'), false);
});

test('a saved link is kept only beside its comment and only when https; a mark only when true and beside a failure (#1315)', () => {
  const load = (design: unknown) => loadRecord({ id: 'r', taskIds: [ID], sessions: [], copies: { design } })?.copies?.design;
  for (const url of ['http://example.com/1', 'javascript:alert(1)', 'nothing', 7]) assert.deepEqual(load({ commentId: 'c1', url }), { commentId: 'c1' });
  assert.equal(load({ url: URL_1 }), undefined);
  assert.deepEqual(load({ commentId: 'c1', isDismissed: true }), { commentId: 'c1' });
  assert.deepEqual(load({ failedAt: AT, isDismissed: 'yes' }), { failedAt: AT });
});

test('the session handoff is never a copied kind, and the log names the task and the kind only (#1262)', () => {
  assert.deepEqual(['brief', 'designBrief', 'design', 'systemDesign', 'handoff', 'x', 7].map(isCopiedKind), [true, true, true, true, false, false, false]);
  assert.equal(describeEvent({ type: 'documentCopied', taskId: ID, kind: 'design', commentId: 'c', url: URL_1 }), 'documentCopied #board:1 design');
  assert.equal(describeEvent({ type: 'documentCopyFailed', taskId: ID, kind: 'design', at: AT }), 'documentCopyFailed #board:1 design');
  for (const type of ['documentCopyDismissed', 'documentCopyCleared'] as const) assert.equal(describeEvent({ type, taskId: ID, kind: 'design' }), `${type} #board:1 design`);
});
