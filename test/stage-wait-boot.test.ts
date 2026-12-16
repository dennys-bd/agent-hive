import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../src/orchestrator.js';
import { renameStages } from '../src/stage-rename.js';
import { savedWork } from '../src/state-guards.js';
import { transitionKey } from '../src/transitions.js';
import type { Activity, Stage, State } from '../src/types.js';
import { approve, listed, live, PASSED, polled } from './fixtures/stage-wait.js';

// A wait outlives a restart of the Hive (#1181): persisted on its activity, read back at boot, its approval still pending.

test('savedWork reads a wait back, its passed list filtered to known conditions in order; anything else reads as none (#1181)', () => {
  const wait = { stage: 'PR', since: '2026-12-14T10:00:00.000Z', passed: ['merge', 'approval', 'other'] };
  assert.deepEqual(savedWork({ wait }).wait, { stage: 'PR', since: '2026-12-14T10:00:00.000Z', passed: ['approval', 'merge'] });
  assert.equal(savedWork({ wait: { stage: 'PR', since: 'later', passed: [] } }).wait, undefined);
  assert.equal(savedWork({ wait: 'PR' }).wait, undefined);
});

test('a boot keeps a pending wait and its approval, and approving after it still fires passed (#1181)', () => {
  const before = polled().state;
  const booted = reduce(before, { type: 'boot' }).state;
  assert.deepEqual(live(booted)?.wait, live(before)?.wait);
  assert.ok(live(booted)?.approval);
  assert.equal(approve(booted).state.tasks[0].stage, 'Done');
});

test('renaming the wait stage renames the wait\'s stage (#1181)', () => {
  const s = polled().state;
  assert.equal(live(renameStages(s, { PR: 'Review' }))?.wait?.stage, 'Review');
});

// The task in its wait stage with no wait on its activity, as a config converted by hand while the Hive was closed leaves it, then `held` on it
const orphaned = (held: Partial<Activity>): State => {
  const { state } = polled();
  return { ...state, activities: state.activities.map(({ wait: _wait, approval: _approval, ...rest }) => ({ ...rest, ...held })) };
};
const pollAgain = (state: State): State => reduce(state, { type: 'poll', source: 'board', items: [listed('PR')] }).state;
const SINCE = '2026-12-14T10:00:00.000Z';

test('a boot drops what an old stage left on a task in a wait stage, and the next poll starts the wait (#1191)', () => {
  const old: Partial<Activity>[] = [{ ci: { stage: 'PR', since: SINCE, reran: [] } }, { approval: { since: SINCE } }, { handover: { prompt: 'fix it' } }, { handoffPending: 'gone:done' }];
  for (const held of old) {
    const booted = reduce(orphaned(held), { type: 'boot' }).state;
    for (const key of Object.keys(held)) assert.equal(key in (live(booted) ?? {}), false, key);
    const wait = live(pollAgain(booted));
    assert.deepEqual([wait?.wait?.passed, wait?.approval !== undefined && wait.approval.since !== SINCE], [[], true]);
  }
});

test('a boot keeps a queued handoff whose transition is still there, and the approval a prompt stage awaits (#1191)', () => {
  const queued: Partial<Activity> = { handover: { prompt: 'write it' }, handoffPending: transitionKey(PASSED) };
  const booted = live(reduce(orphaned(queued), { type: 'boot' }).state);
  assert.deepEqual([booted?.handover, booted?.handoffPending], [queued.handover, queued.handoffPending]);
  const prompt = orphaned({ approval: { since: SINCE } });
  const gated = { ...prompt, stages: prompt.stages.map((s): Stage => (s.name === 'PR' ? { name: 'PR', from: s.from, prompt: 'x', approval: true } : s)) };
  assert.deepEqual(live(reduce(gated, { type: 'boot' }).state)?.approval, { since: SINCE });
});
