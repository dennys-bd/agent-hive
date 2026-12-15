import { afterEach, expect, test } from 'vitest';
import { readTour, writeTour } from '@/lib/tour-state';
import { readView, resetViewState } from '@/lib/view-state';
import { FIRST_TOUR_STEPS } from '../../src/view-state';

afterEach(() => resetViewState()); // also drops writeTour's pending post

test('a home with no tour key reads as the first tour done; writeTour puts the whole progress under tour and readTour reads it back (#937)', () => {
  resetViewState();
  expect(readTour()).toEqual({ seen: FIRST_TOUR_STEPS, done: true });
  writeTour({ seen: ['tools'], done: false });
  expect([readView('tour'), readTour()]).toEqual([{ seen: ['tools'], done: false }, { seen: ['tools'], done: false }]);
});
