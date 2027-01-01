import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ShownItem, ShownProposal } from '../src/types.js';
import { setLanguage } from '../src/ui/i18n.js';
import { WriteCancelled } from '../src/ui/lib/api.js';
import {
  answerOf, APPLIED, isLastApply, NEW_REVIEW, problemText, replacedAt, type Review, tickedOf, withAnswer, withFailedRead, withNext, withRead, withToggle,
} from '../src/ui/lib/proposal-review.js';

// The review page's state (#1411)
beforeEach(() => setLanguage('en'));

const item = (id: string, rest: object = {}): ShownItem =>
  ({ id, kind: 'setup', value: 'x', reason: { text: 'why', source: 'session' }, applied: false, isOutOfDate: false, affects: [], ...rest }) as unknown as ShownItem;
const proposal = (items: ShownItem[], rest: Partial<ShownProposal> = {}): ShownProposal =>
  ({ id: 'p1', at: '2027-01-01T10:00:00.000Z', session: { runId: 'r1', activityId: 'a1', agent: 'claude' }, items, ...rest });
const reading = (...items: ShownItem[]): Review => withRead(NEW_REVIEW, proposal(items));
const ticks = (review: Review): string[] => [...tickedOf(review)];
const OTHER = { workspace: 'api', reach: { kind: 'scope' } };
const refused = (code: string | undefined, rest: object = {}): Error =>
  Object.assign(new Error('the server\'s words'), code === undefined ? {} : { code }, { body: { code, ...rest } });

test('by default only a pending, valid, current item that changes no other workspace is ticked (#1411)', () => {
  const review = reading(item('plain'), item('applied', { applied: true }), item('invalid', { refusal: 'no' }), item('old', { isOutOfDate: true }), item('wide', { affects: [OTHER] }), item('hidden', { value: 'x\u202E' }));
  assert.deepEqual(ticks(review), ['plain']);
  assert.deepEqual(ticks(withToggle(withToggle(review, 'old'), 'plain')), ['old']);
  assert.deepEqual(ticks(withToggle(withToggle(review, 'invalid'), 'applied')), ['plain'], 'neither can be ticked');
});

test('a touch survives a new read and lapses when the value of today it saw changes (#1411)', () => {
  const touched = withToggle(withToggle(reading(item('a', { today: '1' }), item('b', { isOutOfDate: true, today: '1' })), 'a'), 'b');
  assert.deepEqual(ticks(withRead(touched, proposal([item('a', { today: '1' }), item('b', { isOutOfDate: true, today: '1' })]))), ['b']);
  assert.deepEqual(ticks(withRead(touched, proposal([item('a', { today: '2' }), item('b', { isOutOfDate: true, today: '2' })]))), ['a']);
});

test('another proposal never takes the place of the one shown until it is asked for (#1411)', () => {
  const other = proposal([item('z')], { id: 'p2', at: '2027-01-01T11:00:00.000Z' });
  const review = withRead(withToggle(reading(item('a')), 'a'), other);
  assert.equal(review.shown?.id, 'p1');
  assert.equal(replacedAt(review), other.at);
  const next = withNext(review);
  assert.deepEqual([next.shown?.id, ticks(next), replacedAt(next)], ['p2', ['z'], undefined]);
  assert.equal(withRead(review, proposal([item('a')])).next, undefined);
});

test('a newer summary tells of another proposal before it is read, an older one does not (#1411)', () => {
  const review = reading(item('a'));
  assert.equal(replacedAt(review, { id: 'p2', at: '2027-01-01T11:00:00.000Z' }), '2027-01-01T11:00:00.000Z');
  assert.equal(replacedAt(review, { id: 'p0', at: '2027-01-01T09:00:00.000Z' }), undefined);
  assert.equal(replacedAt(NEW_REVIEW, { id: 'p2', at: '2027-01-01T11:00:00.000Z' }), undefined);
});

test('a failed read keeps what is shown, and says so only with nothing shown (#1411)', () => {
  assert.equal(withFailedRead(NEW_REVIEW).hasFailedToRead, true);
  const kept = withFailedRead({ ...reading(item('a')), isRereading: true });
  assert.deepEqual([kept.hasFailedToRead, kept.isRereading, kept.shown?.id], [false, false, 'p1']);
  assert.equal(withRead(withFailedRead(NEW_REVIEW), proposal([])).hasFailedToRead, false);
});

test('applied items read as applied at once, and the last ones close the proposal (#1411)', () => {
  const review = withAnswer(reading(item('a'), item('b')), APPLIED, ['a']);
  assert.deepEqual(review.shown?.items.map((each) => each.applied), [true, false]);
  assert.deepEqual([ticks(review), review.isRereading], [['b'], true]);
  const shown = proposal([item('a', { applied: true }), item('b'), item('c')]);
  assert.deepEqual([isLastApply(shown, ['b']), isLastApply(shown, ['b', 'c'])], [false, true]);
});

test('a refused item is named, and unticking it clears the error (#1411)', () => {
  const answer = answerOf(refused('item_refused', { item: 'b' }));
  assert.deepEqual(answer, { isUnchanged: true, isStale: false, problem: { kind: 'refused', item: 'b', reason: 'the server\'s words' } });
  const review = withAnswer(reading(item('a'), item('b', { kind: 'variable', name: 'testCommand' })), answer, []);
  assert.deepEqual(ticks(review), ['a', 'b']);
  assert.equal(problemText(review.problem!, review.shown!), 'nothing was applied: testCommand was refused · untick the item or ask for a fix in the session');
  assert.equal(withToggle(review, 'a').problem, review.problem);
  assert.equal(withToggle(review, 'b').problem, undefined);
  const invalid = withRead(review, proposal([item('a'), item('b', { kind: 'variable', name: 'testCommand', refusal: 'no' })]));
  assert.equal(invalid.problem, undefined, 'it can no longer be unticked, and its own line says why');
});

test('each code has its words and what is read after it (#1411)', () => {
  const kept = { isUnchanged: true, isStale: false };
  const reread = { isUnchanged: true, isStale: true };
  const unknown = { isUnchanged: false, isStale: true };
  const message = (text: string) => ({ problem: { kind: 'message', text } });
  assert.deepEqual(answerOf(refused('workspace_refused')), { ...reread, ...message('nothing was applied: the server\'s words') });
  assert.deepEqual(answerOf(refused('item_not_pending')), { ...reread, ...message('nothing was applied: the proposal changed meanwhile') });
  assert.deepEqual(answerOf(refused('stale_proposal')), reread);
  assert.deepEqual(answerOf(refused('not_written')), { ...kept, ...message('nothing was applied: the settings could not be saved · the detail is in hive.log') });
  assert.deepEqual(answerOf(refused('not_activated')), { ...unknown, toast: 'the settings were saved, but the Hive could not start using all of them · the detail is in hive.log' });
  assert.deepEqual(answerOf(refused('unknown_workspace')), { ...kept, ...message('this workspace is no longer in the Hive') });
  const unconfirmed = { ...unknown, ...message('the apply could not be confirmed · the detail is in hive.log') };
  for (const err of [refused('proposal_failed'), refused(undefined), new TypeError('fetch failed'), refused('item_refused')]) assert.deepEqual(answerOf(err), unconfirmed);
  assert.deepEqual(answerOf(new WriteCancelled()), kept);
});

test('the server\'s words write out what does not show (#1411)', () => {
  const sent = Object.assign(new Error('no \u202Esuch'), { code: 'item_refused' }, { body: { item: 'a' } });
  assert.deepEqual(answerOf(sent).problem, { kind: 'refused', item: 'a', reason: 'no ⟨U+202E⟩such' });
});
