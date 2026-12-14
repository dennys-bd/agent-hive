import { afterEach, expect, test } from 'vitest';
import { readTourStep, writeTour } from '@/lib/tour-state';
import { readView, resetViewState } from '@/lib/view-state';
import { TOUR_STEPS } from '../../src/view-state';

afterEach(() => resetViewState()); // also drops writeTour's pending post

test('the seven steps run tools, workspace, source, flow, start, activity, automation (#657)', () => {
  expect(TOUR_STEPS).toEqual(['tools', 'workspace', 'source', 'flow', 'start', 'activity', 'automation']);
});

test('tour reads each step; done, unset and anything else read as no tour, so a home the boot did not start never shows it (#657)', () => {
  for (const step of TOUR_STEPS) {
    resetViewState({ tour: { step } });
    expect(readTourStep()).toBe(step);
  }
  for (const value of [undefined, { done: true }, null, 'tools', 3, [{ step: 'tools' }], { step: 'pick-flow' }, { step: 3 }, {}]) {
    resetViewState(value === undefined ? {} : { tour: value });
    expect(readTourStep(), JSON.stringify(value)).toBeUndefined();
  }
});

test('writeTour puts the whole value under tour and readTourStep reads it back (#657)', () => {
  resetViewState();
  writeTour({ step: 'source' });
  expect([readView('tour'), readTourStep()]).toEqual([{ step: 'source' }, 'source']);
  writeTour({ done: true });
  expect([readView('tour'), readTourStep()]).toEqual([{ done: true }, undefined]);
});
