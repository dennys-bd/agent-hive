// .tsx without JSX: vitest.config.ts only picks test/ui/**/*.test.tsx
import { beforeEach, expect, test } from 'vitest';
import { setLanguage } from '@/i18n';
import { waitText } from '@/lib/wait-text';
import type { Stage, StageCi, State, Task, WaitCondition } from '../../src/types';
import { flowed } from '../fixtures/main-flow.js';
import { withWork } from '../fixtures/work';

// What an external wait says (#1268): the conditions still held, and nothing else.
const since = '2026-12-20T10:00:00.000Z';
const WAIT: Stage = { name: 'wait', from: {}, action: 'wait', conditions: ['approval', 'ci', 'reviews', 'merge'] };
const TASK: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'wait', boardColumn: '', auto: true };
const EMPTY = { tasks: [TASK], workers: [], activities: [], activityRecords: [] } as unknown as State;
const stateOf = (passed: WaitCondition[], ci?: Partial<StageCi>, stage: Partial<Stage> = {}): State =>
  withWork({ ...EMPTY, ...flowed([{ ...WAIT, ...stage }], []) }, 'I1', { wait: { stage: 'wait', since, passed }, ...(ci === undefined ? {} : { ci: { stage: 'wait', since, reran: [], ...ci } }) });

beforeEach(() => setLanguage('en'));

test('one condition is named with no colon; more are a list in the stage\'s order, CI with its count (#1268)', () => {
  expect(waitText(TASK, stateOf(['ci', 'merge']))).toEqual({ text: 'waiting for reviews', title: 'reviews: pending', isFailed: false });
  expect(waitText(TASK, stateOf(['reviews', 'merge'], { done: 4, total: 6 }))).toEqual({ text: 'waiting for CI · 4/6', title: 'CI: 4 of 6 checks done, 2 still running', isFailed: false });
  expect(waitText(TASK, stateOf([], { done: 4, total: 6 })).text).toBe('waiting: CI · 4/6; reviews; merge');
  expect(waitText(TASK, stateOf([], { done: 4, total: 6 })).title).toBe('CI: 4 of 6 checks done, 2 still running; reviews: pending; merge: pending');
});

test('a CI awaiting a maintainer or a PR says so in the tooltip only, with no count (#1268)', () => {
  expect(waitText(TASK, stateOf(['merge'], { awaiting: 2, done: 0, total: 3 }))).toEqual({ text: 'waiting: CI; reviews', title: 'CI: awaits a maintainer; reviews: pending', isFailed: false });
  expect(waitText(TASK, stateOf(['reviews', 'merge'], { waitingPr: true }))).toEqual({ text: 'waiting for CI', title: 'CI: waiting for the PR', isFailed: false });
});

test('a CI with no re-run is the one thing said, and it failed; not once CI passed (#1268)', () => {
  expect(waitText(TASK, stateOf([], { noRerun: true }))).toEqual({ text: 'CI failed', title: 'CI: failed; reviews: pending; merge: pending', isFailed: true });
  expect(waitText(TASK, stateOf(['ci', 'merge'], { noRerun: true })).isFailed).toBe(false);
});

test('a merge the approval makes is not waited for; with nothing held, or the stage gone, it is just an external wait (#1268)', () => {
  expect(waitText(TASK, stateOf(['ci'], undefined, { onApprove: ['merge'] })).text).toBe('waiting for reviews');
  expect(waitText(TASK, stateOf(['ci', 'reviews', 'merge']))).toEqual({ text: 'external wait', isFailed: false });
  expect(waitText(TASK, { ...stateOf([]), stages: [] })).toEqual({ text: 'external wait', isFailed: false });
});

test('in Portuguese (#1268)', () => {
  setLanguage('pt');
  expect(waitText(TASK, stateOf(['merge'], { done: 4, total: 6 })).text).toBe('aguardando: CI · 4/6; revisões');
  expect(waitText(TASK, stateOf(['ci', 'reviews'])).text).toBe('aguardando merge');
});
