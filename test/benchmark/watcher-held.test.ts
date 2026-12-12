import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UsageRule } from '../../src/types.js';
import { type HeldLimits, heldRule } from '../../src/benchmark/watcher.js';
import { worker } from './fixtures.js';

const CAP: UsageRule = { source: 'week', percent: 90, maxWorkers: 0 };
const ONE: UsageRule = { source: 'week', percent: 80, maxWorkers: 1 };
const RED: UsageRule = { source: 'session', percent: 95, signal: 'red' };
const YELLOW: UsageRule = { source: 'session', percent: 70, signal: 'yellow' };
const limits = (floor: HeldLimits['floor'], signalRules: UsageRule[] = [], capRules: UsageRule[] = []): HeldLimits => ({ floor, signalRules, capRules });

test('heldRule names the zero-cap rule over a red signal rule, else the signal rule; yellow holds as red does (#1151)', () => {
  assert.deepEqual(heldRule({ workers: [], effective: limits({ signal: 'red', maxWorkers: 0 }, [RED], [CAP]) }), CAP);
  assert.deepEqual(heldRule({ workers: [], effective: limits({ signal: 'red' }, [RED]) }), RED);
  assert.deepEqual(heldRule({ workers: [], effective: limits({ signal: 'yellow' }, [YELLOW]) }), YELLOW);
  assert.deepEqual(heldRule({ workers: [worker(1, 'r1', { status: 'waiting' })], effective: limits({ signal: 'red' }, [RED]) }), RED, 'a worker on a question is not working');
});

test('heldRule answers nothing with a working worker, a cap above 0, a yellow no rule set, or no rule floor at all (#1151)', () => {
  assert.equal(heldRule({ workers: [worker(1, 'r1')], effective: limits({ signal: 'red', maxWorkers: 0 }, [RED], [CAP]) }), undefined);
  assert.equal(heldRule({ workers: [], effective: limits({ signal: 'green', maxWorkers: 1 }, [], [ONE]) }), undefined);
  assert.equal(heldRule({ workers: [], effective: limits({ signal: 'yellow' }) }), undefined);
  assert.equal(heldRule({ workers: [], effective: limits({ signal: 'green' }) }), undefined);
  assert.equal(heldRule({ workers: [] }), undefined);
});
