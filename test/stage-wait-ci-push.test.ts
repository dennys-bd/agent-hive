import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../src/orchestrator.js';
import type { CiPrRead, State } from '../src/types.js';
import { check, pr } from './fixtures/stage-ci.js';
import { approve, deepFreeze, live } from './fixtures/stage-wait.js';
import { after, clock, logsIn, read, stageOf, typesOf, waiting, WITH_APPROVAL } from './fixtures/stage-wait-ci.js';

// A wait whose CI passed reads on (#1183): a later read that is no pass takes it back, with a clock of its own.

const GREEN = [pr([check('build', 'success')])];
const PUSHED = [pr([check('build', 'pending')], 'h2')];
const green = (wait = WITH_APPROVAL): State => read(waiting(wait), GREEN).state;

test('a running check on a new head takes ci out of passed and restarts its clock; an approve then fires nothing and the next pass does (#1183)', () => {
  const s = green();
  const at = after(s, 60);
  const pushed = read(s, PUSHED, at).state;
  assert.deepEqual([live(pushed)?.wait?.passed, live(pushed)?.ci?.since, live(pushed)?.ci?.done, live(pushed)?.ci?.total], [[], at, 0, 1]);
  const approved = approve(pushed).state;
  assert.deepEqual([stageOf(approved), live(approved)?.wait?.passed], ['PR', ['approval']]);
  assert.equal(stageOf(read(approved, GREEN).state), 'Done');
});

test('a required check not reported yet after a late push is timed from that read, not from the wait\'s start (#1183)', () => {
  const s = green({ ...WITH_APPROVAL, ciChecks: 'required', queueTimeout: '30m' });
  const missing: CiPrRead[] = [{ ...pr([], 'h2'), required: ['build'] }];
  const pushed = read(s, missing, after(s, 60)).state;
  assert.equal(stageOf(pushed), 'PR', 'an hour of waiting is not the new push\'s queue');
  assert.equal(stageOf(read(pushed, missing, after(pushed, 29)).state), 'PR');
  assert.equal(stageOf(read(pushed, missing, after(pushed, 31)).state), 'Build');
});

test('a re-run asked on GitHub after a pass is queued from the read that saw it, not from its old suite, by a read and by the clock (#1183)', () => {
  const s = green({ ...WITH_APPROVAL, queueTimeout: '30m' });
  const requeued = [pr([check('build', 'pending', { queuedAt: after(s, 0) })])]; // GitHub keeps the suite, so its creation time is the first run's
  const back = read(s, requeued, after(s, 180)).state;
  assert.deepEqual([stageOf(back), live(back)?.wait?.passed], ['PR', []], 'three hours of waiting are not the re-run\'s queue');
  assert.equal(stageOf(clock(back, after(back, 29)).state), 'PR');
  assert.equal(stageOf(clock(back, after(back, 31)).state), 'Build');
  assert.equal(stageOf(read(back, requeued, after(back, 31)).state), 'Build');
});

test('a failure after a pass is out of passed before its logs are in: an approve in between fires nothing, the logs fire ciFailed (#1183)', () => {
  const failing = read(green(), [pr([check('build', 'failure')], 'h2')]);
  assert.deepEqual([live(failing.state)?.wait?.passed, live(failing.state)?.ci?.collecting, typesOf(failing.effects)], [[], true, ['ciCollect']]);
  const approved = approve(failing.state).state;
  assert.equal(stageOf(approved), 'PR');
  assert.equal(stageOf(logsIn(approved, ['build']).state), 'Build');
});

test('rerunOnce re-runs the new head once after a pass, the old heads kept (#1183)', () => {
  const failure = (head: string): CiPrRead[] => [pr([check('build', 'failure', { runId: 11, at: '2100-01-01T00:00:00Z' })], head)];
  const rerun = read(waiting({ ...WITH_APPROVAL, rerunOnce: true }), failure('h1')).state;
  const passed = read(rerun, GREEN).state;
  assert.deepEqual(live(passed)?.ci?.reran, ['h1']);
  const again = read(passed, failure('h2'));
  assert.deepEqual([typesOf(again.effects), live(again.state)?.ci?.reran, live(again.state)?.wait?.passed], [['ciRerun'], ['h1', 'h2'], []]);
  assert.deepEqual(typesOf(read(again.state, failure('h2')).effects), ['ciCollect']);
});

test('a merge block is ignored on a read that starts with ci passed, and judged again once the pass was taken back (#1183)', () => {
  const s = green();
  for (const block of [{ conflicting: true as const }, { behind: true as const }, { unsigned: ['abc1234'] }]) {
    assert.equal(live(read(s, [{ ...GREEN[0], ...block }]).state), live(s));
  }
  const pushed = read(s, [{ ...PUSHED[0], behind: true }]).state;
  assert.deepEqual([stageOf(pushed), live(pushed)?.wait?.passed], ['PR', []]);
  assert.equal(stageOf(read(pushed, [{ ...PUSHED[0], behind: true }]).state), 'Build');
});

test('a tick after a pass judges nothing, and a boot keeps the pass and its CI (#1183)', () => {
  const s = green({ ...WITH_APPROVAL, timeout: '1m', queueTimeout: '1m' });
  assert.equal(live(clock(s, after(s, 600)).state), live(s));
  const booted = reduce(s, { type: 'boot' }).state;
  assert.deepEqual([live(booted)?.wait, live(booted)?.ci], [live(s)?.wait, live(s)?.ci]);
});

test('taking a pass back never writes to its input (#1183)', () => {
  const frozen = deepFreeze(green({ ...WITH_APPROVAL, rerunOnce: true, queueTimeout: '1m' }));
  for (const prs of [[], PUSHED, [pr([check('build', 'failure', { runId: 11 })], 'h2')]]) read(frozen, prs, after(frozen, 60));
});
