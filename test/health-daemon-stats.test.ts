import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoopStats, type LoopHistogram } from '../src/health/daemon-stats.js';

const NS_PER_MS = 1e6;

function fakeHistogram(window: { count: number; mean: number; p99: number }): { histogram: LoopHistogram; calls: string[] } {
  const calls: string[] = [];
  const histogram: LoopHistogram = {
    count: window.count, mean: window.mean * NS_PER_MS,
    percentile: (n) => { calls.push(`p${n}`); return window.p99 * NS_PER_MS; },
    reset: () => { calls.push('reset'); },
    enable: () => { calls.push('enable'); return true; },
    disable: () => { calls.push('disable'); return true; },
  };
  return { histogram, calls };
}

test('the event loop\'s figures leave out the monitor\'s own 20 ms, and each take starts a new window (#975)', () => {
  const { histogram, calls } = fakeHistogram({ count: 500, mean: 24, p99: 31 });
  const stats = createLoopStats(histogram);
  assert.deepEqual(stats.take(), { mean: 4, p99: 11 });
  stats.stop();
  assert.deepEqual(calls, ['enable', 'p99', 'reset', 'disable']);
});

test('a timer that fired early reads 0, never a negative delay (#975)', () => {
  assert.deepEqual(createLoopStats(fakeHistogram({ count: 9, mean: 19, p99: 19.5 }).histogram).take(), { mean: 0, p99: 0 });
});

test('a window with no measure has no figures: its mean is NaN (#975)', () => {
  assert.equal(createLoopStats(fakeHistogram({ count: 0, mean: Number.NaN, p99: 0 }).histogram).take(), undefined);
});
