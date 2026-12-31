import { expect, test } from 'vitest';
import { movePin, restoredLayout, startedNeeding, stepTarget } from '@/lib/monitor-organize';
import { DEFAULT_MONITOR_VIEW, type MonitorPin, type MonitorView } from '@/lib/monitor-view';

// organizar's rules (#967)
const pinsOf = (...keys: string[]): MonitorPin[] => keys.map((activity) => ({ activity, size: '2x1' }));
const order = (pins: readonly MonitorPin[]): string => pins.map(({ activity }) => activity).join('');

test('movePin puts a pin before another or last, with its size, and touches no other (#967)', () => {
  const pins = pinsOf('A', 'B', 'C');
  expect(order(movePin(pins, 'C', { before: 'A' }))).toBe('CAB');
  expect(order(movePin(pins, 'A', { before: 'C' }))).toBe('BAC');
  expect(order(movePin(pins, 'A', 'end'))).toBe('BCA');
  expect(movePin(pins, 'A', 'end').at(-1)).toEqual({ activity: 'A', size: '2x1' });
  expect(order(pins)).toBe('ABC');
});

test('movePin with an unknown pin or target, or before itself, moves nothing (#967)', () => {
  const pins = pinsOf('A', 'B');
  expect([movePin(pins, 'Z', 'end'), movePin(pins, 'A', { before: 'Z' }), movePin(pins, 'A', { before: 'A' })].map(order)).toEqual(['AB', 'AB', 'AB']);
});

test('stepTarget goes one place among the panels shown, and nowhere at the ends (#967)', () => {
  const shown = ['A', 'B', 'C'];
  expect(stepTarget(shown, 'B', -1)).toEqual({ before: 'A' });
  expect(stepTarget(shown, 'A', 1)).toEqual({ before: 'C' });
  expect(stepTarget(shown, 'B', 1)).toBe('end');
  expect([stepTarget(shown, 'A', -1), stepTarget(shown, 'C', 1), stepTarget(shown, 'Z', 1), stepTarget(shown, 'Z', -1)]).toEqual([undefined, undefined, undefined, undefined]);
});

test('a pin of an activity not listed keeps its place among its neighbours as another steps over it (#967)', () => {
  const pins = pinsOf('A', 'gone', 'B', 'C'); // shown: A B C
  const step = (key: string, by: -1 | 1): string => order(movePin(pins, key, stepTarget(['A', 'B', 'C'], key, by) ?? 'end'));
  expect(step('B', -1)).toBe('BAgoneC');
  expect(step('A', 1)).toBe('goneBAC');
});

test('restoredLayout: the order given, 1x1 and 3 columns; pins not listed last, none dropped, the rest untouched (#967)', () => {
  const view: MonitorView = { ...DEFAULT_MONITOR_VIEW, pins: pinsOf('gone', 'C', 'old', 'A'), columns: 4, autoPin: true, filter: 'active' };
  const restored = restoredLayout(view, ['A', 'B', 'C']);
  expect(restored).toEqual({ ...view, pins: ['A', 'C', 'gone', 'old'].map((activity) => ({ activity, size: '1x1' })), columns: 3 });
  expect(restoredLayout(restored, ['A', 'B', 'C'])).toBe(restored);
});

test('startedNeeding: what turned to need the user, and nothing on the first list (#967)', () => {
  const now = new Map([['waits', true], ['works', false]]);
  expect(startedNeeding(undefined, now)).toEqual([]);
  expect(startedNeeding(new Map([['waits', false], ['works', false]]), now)).toEqual(['waits']);
  expect(startedNeeding(new Map([['waits', true]]), now)).toEqual([]); // still waiting, or from waiting to approval
  expect(startedNeeding(new Map(), now)).toEqual(['waits']); // new, and already waiting
});
