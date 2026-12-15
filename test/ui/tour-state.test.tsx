import { afterEach, expect, test } from 'vitest';
import { dismissTip, readTour, tipDismissedAt, writeTour } from '@/lib/tour-state';
import { readView, resetViewState } from '@/lib/view-state';
import { FIRST_TOUR_STEPS } from '../../src/view-state';

afterEach(() => resetViewState()); // also drops writeTour's pending post

test('a home with no tour key reads as the first tour done; writeTour puts the whole progress under tour and readTour reads it back (#937)', () => {
  resetViewState();
  expect(readTour()).toEqual({ seen: FIRST_TOUR_STEPS, done: true });
  writeTour({ seen: ['tools'], done: false });
  expect([readView('tour'), readTour()]).toEqual([{ seen: ['tools'], done: false }, { seen: ['tools'], done: false }]);
});

test('the tip is dismissed per app, at the losses it had; a broken value reads as never dismissed (#937)', () => {
  resetViewState({ devToolsTip: [1] });
  expect(tipDismissedAt('a')).toBeUndefined();
  dismissTip('a', 0);
  dismissTip('b', 2);
  expect([tipDismissedAt('a'), tipDismissedAt('b'), readView('devToolsTip')]).toEqual([0, 2, { a: 0, b: 2 }]);
});
