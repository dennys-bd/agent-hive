import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFacts } from '../src/fact-derive.js';
import { reduce } from '../src/orchestrator.js';
import { END, type CiPrRead, type HiveEvent, type State } from '../src/types.js';
import { check, pr } from './fixtures/stage-ci.js';
import { approve, live, PASSED } from './fixtures/stage-wait.js';
import { after, CI_FAILS, logsIn, ONLY_CI, read, stageOf, waiting, WITH_APPROVAL } from './fixtures/stage-wait-ci.js';

// What a wait's CI leaves in the event log and in the try history (#1183).

const GREEN = [pr([check('build', 'success')])];
const RED = [pr([check('build', 'failure'), check('test', 'failure')])];
// The CI records one event writes, `minutes` after the wait's CI clock
function records(s: State, event: HiveEvent, minutes: number): unknown[] {
  const facts = deriveFacts(s, reduce(s, event).state, event, Date.parse(after(s, minutes)));
  return facts.flatMap((r): unknown[] => (r.event === 'ci.ended' ? [[r.verdict, r.level, r.duration_ms / 60_000]] : r.event === 'ci.fallback' ? ['fallback'] : []));
}
const readOf = (s: State, prs: CiPrRead[], minutes: number): HiveEvent => ({ type: 'ciRead', activityId: live(s)?.id ?? '', at: after(s, minutes), prs });
const logsOf = (s: State): HiveEvent => ({ type: 'ciFailed', activityId: live(s)?.id ?? '', names: ['build'], output: 'x' });

test('ci.ended is passed once when CI passes with the approval pending, when it ends the wait, and when no transition takes the pass (#1183)', () => {
  const s = waiting();
  assert.deepEqual(records(s, readOf(s, GREEN, 5), 5), [['passed', 'info', 5]]);
  const green = read(s, GREEN).state;
  assert.deepEqual(records(green, readOf(green, GREEN, 6), 6), [], 'the same pass again is no end');
  const approved = approve(s).state;
  assert.deepEqual(records(approved, readOf(approved, GREEN, 5), 5), [['passed', 'info', 5]]);
  const unrouted = waiting(ONLY_CI, []);
  assert.equal(live(reduce(unrouted, readOf(unrouted, GREEN, 5)).state)?.stopped, true);
  assert.deepEqual(records(unrouted, readOf(unrouted, GREEN, 5), 5), [['passed', 'info', 5]]);
});

test('ci.ended is failed on ciFailed, also when the transition loops into the wait, and a pass after a push counts from that push (#1183)', () => {
  for (const transitions of [[PASSED, CI_FAILS], [PASSED], [PASSED, { ...CI_FAILS, to: 'PR' }]]) {
    const s = read(waiting(WITH_APPROVAL, transitions), RED).state;
    assert.deepEqual(records(s, logsOf(s), 2), [['failed', 'warn', 2]]);
  }
  const s = read(waiting(), GREEN).state;
  const pushed = read(s, [pr([check('build', 'pending')], 'h2')], after(s, 60)).state;
  assert.deepEqual(records(pushed, readOf(pushed, GREEN, 3), 3), [['passed', 'info', 3]]);
});

test('ci.ended keeps its verdict when the transition takes the task out of the Hive (#1183)', () => {
  const s = waiting({ ...ONLY_CI, timeout: '30m' }, [{ ...PASSED, to: END }, { from: 'PR', to: END, when: 'ciFailed' }]);
  const running = [pr([check('build', 'pending', { startedAt: after(s, 0) })])];
  assert.equal(reduce(s, readOf(s, GREEN, 5)).state.tasks.length, 0);
  assert.deepEqual(records(s, readOf(s, GREEN, 5), 5), [['passed', 'info', 5]]);
  assert.deepEqual(records(s, readOf(s, [{ ...GREEN[0], behind: true }], 5), 5), [['failed', 'warn', 5]]);
  assert.deepEqual(records(s, readOf(s, running, 31), 31), [['failed', 'warn', 31]]);
  const collecting = read(s, RED).state;
  assert.deepEqual(records(collecting, logsOf(collecting), 2), [['failed', 'warn', 2]]);
});

test('a first read that falls back and passes writes both records; one that only falls back writes the fallback (#1183)', () => {
  const s = waiting({ ...WITH_APPROVAL, ciChecks: 'required' });
  assert.deepEqual(records(s, readOf(s, GREEN, 1), 1), ['fallback', ['passed', 'info', 1]]);
  assert.deepEqual(records(s, readOf(s, [pr([check('build', 'pending')])], 1), 1), ['fallback']);
});

test('a ciFailed try names every failed check as its cause and the log\'s first line as its error (#1183)', () => {
  const s = waiting(WITH_APPROVAL, [PASSED, { ...CI_FAILS, maxTries: 2 }]);
  const { state } = logsIn(read(s, RED).state, ['build', 'test'], '\nbuild log\nmore');
  const [{ cause, error, n, stage }] = live(state)?.tryLog ?? [];
  assert.deepEqual({ cause, error, n, stage }, { cause: 'build, test', error: 'build log', n: 1, stage: 'Build' });
  assert.equal(stageOf(state), 'Build');
});
