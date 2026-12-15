import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../src/orchestrator.js';
import { renameStages } from '../src/stage-rename.js';
import { savedWork } from '../src/state-guards.js';
import { approve, live, polled } from './fixtures/stage-wait.js';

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
