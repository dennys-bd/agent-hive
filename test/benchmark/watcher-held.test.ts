import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UsageRule } from '../../src/types.js';
import { DONE_STAGE, type HeldLimits, heldRule, type Snapshot, type WatchClient, type WatchDeps, watchRun } from '../../src/benchmark/watcher.js';
import { clock, NO_PRESS, snap, task, watchTask, worker } from './fixtures.js';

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

const AT = new Date('2026-12-11T22:00:00.000Z');
const OPEN = snap([task(1, 'Spec')]);
const DONE = snap([task(1, DONE_STAGE)]);
const heldBy = (rule: UsageRule): Snapshot => ({ ...OPEN, effective: rule.maxWorkers === 0 ? limits({ signal: 'green', maxWorkers: 0 }, [], [rule]) : limits({ signal: 'red' }, [rule]) });

function reads(list: (Snapshot | Error)[]): WatchClient {
  let i = 0;
  return {
    state: async () => {
      const next = list[Math.min(i, list.length - 1)];
      i += 1;
      if (next instanceof Error) throw next;
      return next;
    },
    setAuto: async () => undefined, setGreen: async () => undefined, interventions: async () => [], ...NO_PRESS,
  };
}
const depsOf = (list: (Snapshot | Error)[], time: ReturnType<typeof clock>, timeoutMs = 3_600_000): WatchDeps =>
  ({ client: reads(list), now: time.now, sleep: time.sleep, log: () => undefined, timeoutMs, pollMs: 1000, manualStages: [], entryStage: 'Spec' });

test('the watch adds a held span only between two held reads, never across a failed read or a change of the slept time (#1151)', async () => {
  const H = heldBy(CAP);
  const straight = await watchRun([watchTask(1)], depsOf([H, H, new Error('ECONNREFUSED'), H, H, DONE], clock(AT)));
  assert.deepEqual([straight.end, straight.heldMs], [{ outcome: 'done' }, 2000]);
  const time = clock(AT);
  const slept = (): number => (time.now().getTime() - AT.getTime() >= 2000 ? 500 : 0); // the experiment slept between the 2nd and 3rd reads
  const across = await watchRun([watchTask(1)], { ...depsOf([H, H, H, H, DONE], time), sleptMs: slept });
  assert.deepEqual([across.end, across.heldMs], [{ outcome: 'done' }, 2000]);
});

test('the watch calls onHeld once per change of the holding rule, with the held total so far (#1151)', async () => {
  const seen: { heldBy?: UsageRule; heldMs: number }[] = [];
  const result = await watchRun([watchTask(1)], { ...depsOf([OPEN, heldBy(CAP), heldBy(CAP), heldBy(RED), DONE], clock(AT)), onHeld: (held) => { seen.push(held); } });
  assert.deepEqual(seen, [{ heldBy: CAP, heldMs: 0 }, { heldBy: RED, heldMs: 2000 }, { heldMs: 2000 }]);
  assert.equal(result.heldMs, 2000);
});

test('the watch does not time out a run whose only elapsed time is held, and still times out the same run unheld (#1151)', async () => {
  const held = await watchRun([watchTask(1)], depsOf([...Array<Snapshot>(10).fill(heldBy(CAP)), DONE], clock(AT), 5000));
  assert.deepEqual(held.end, { outcome: 'done' });
  const free = await watchRun([watchTask(1)], depsOf([...Array<Snapshot>(10).fill(OPEN), DONE], clock(AT), 5000));
  assert.deepEqual([free.end, free.heldMs], [{ outcome: 'timeout' }, 0]);
});
