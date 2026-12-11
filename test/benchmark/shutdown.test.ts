import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../../src/orchestrator.js';
import type { ExperimentStatus } from '../../src/types.js';
import { experiment, stateWith } from './fixtures.js';

// #1145: a live experiment's runs work in their own daemons, so shutdown when done must wait for the experiment as it waits for a worker.

const armedWith = (status: ExperimentStatus) => reduce(stateWith(experiment({ id: 'e1', status })), { type: 'setShutdown', armed: true });
const firedShutdown = (effects: readonly { type: string }[]): boolean => effects.some((e) => e.type === 'shutdown');

test('a running or sleeping experiment holds shutdown when done (#1145)', () => {
  for (const status of ['running', 'sleeping'] as const) {
    const armed = armedWith(status);
    assert.ok(armed.state.shutdown, `${status} holds the shutdown`);
    assert.equal(firedShutdown(armed.effects), false);
  }
});

test('a draft, done or cancelled experiment holds nothing (#1145)', () => {
  for (const status of ['draft', 'done', 'cancelled'] as const) {
    const armed = armedWith(status);
    assert.deepEqual([armed.state.shutdown, firedShutdown(armed.effects)], [undefined, true], status);
  }
});

test('the shutdown fires once the experiment finishes or is cancelled (#1145)', () => {
  for (const end of ['benchmarkFinished', 'benchmarkCancelled'] as const) {
    const ended = reduce(armedWith('running').state, { type: end, id: 'e1' });
    assert.deepEqual([ended.state.shutdown, firedShutdown(ended.effects)], [undefined, true], end);
  }
});
