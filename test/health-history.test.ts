import { test } from 'node:test';
import assert from 'node:assert/strict';
import { append } from '../src/health/history.js';
import type { HealthPoint } from '../src/health/types.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const every = (ms: number, count: number): HealthPoint[] => Array.from({ length: count }, (_, i) => ({ at: i * ms, value: i }));

test('append keeps the last 180 points, oldest first, and leaves its input as it was (#975)', () => {
  const before = every(SECOND, 180);
  const after = append(before, { at: 180 * SECOND, value: 180 });
  assert.equal(after.length, 180);
  assert.deepEqual([after[0]?.value, after.at(-1)?.value], [1, 180]);
  assert.equal(before.length, 180);
  assert.equal(before[0]?.value, 0);
});

test('append drops the points older than 30 minutes before the new one: a Mac that slept shows no hours (#975)', () => {
  const kept = append([{ at: 0, value: 1 }, { at: 1, value: 2 }, { at: 20 * MINUTE, value: 3 }], { at: 30 * MINUTE + 1, value: 4 });
  assert.deepEqual(kept.map((p) => p.value), [2, 3, 4]);
  assert.deepEqual(append(kept, { at: 300 * MINUTE, value: 5 }), [{ at: 300 * MINUTE, value: 5 }]);
});
