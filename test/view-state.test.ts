import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_TOUR_STEPS, NEW_TOUR, TOUR_STEPS, tourProgressOf } from '../src/view-state.js';

// The stored tour progress (#937), and what the homes of #657 hold
test('tourProgressOf reads the per-step progress as it is, in order and with only the steps it knows (#937)', () => {
  assert.deepEqual(tourProgressOf(NEW_TOUR), { seen: [], done: false });
  assert.deepEqual(tourProgressOf({ seen: ['source', 'tools', 'gone', 3], done: false }), { seen: ['tools', 'source'], done: false });
  assert.deepEqual(tourProgressOf({ seen: [...TOUR_STEPS], done: true }), { seen: [...TOUR_STEPS], done: true });
});

test('tourProgressOf reads a #657 step as the steps before it seen (#937)', () => {
  for (const [index, step] of FIRST_TOUR_STEPS.entries()) {
    assert.deepEqual(tourProgressOf({ step }), { seen: FIRST_TOUR_STEPS.slice(0, index), done: false }, step);
  }
});

test('tourProgressOf reads no tour, a finished #657 tour and anything unreadable as that tour seen and done (#937)', () => {
  for (const value of [undefined, { done: true }, null, 'tools', 3, [{ step: 'tools' }], { step: 'pick-flow' }, { step: 3 }, {}, { seen: 'all', done: true }, { seen: [] }]) {
    assert.deepEqual(tourProgressOf(value), { seen: [...FIRST_TOUR_STEPS], done: true }, JSON.stringify(value));
  }
});
