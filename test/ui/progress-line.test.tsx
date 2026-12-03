import { beforeEach, expect, test } from 'vitest';
import { setLanguage } from '@/i18n';
import { progressLine } from '@/lib/progress-line';
import type { Worker, WorkerProgress } from '../../src/types';

const NOW = Date.parse('2026-12-03T10:10:00.000Z');
const PAIR: WorkerProgress = { text: 'Task 6: the reducer rule', done: 6, total: 11, at: '2026-12-03T10:00:00.000Z' };
const worker = (id: string, extra: Partial<Worker> = {}): Worker => ({ id, runId: `run-${id}`, status: 'working', ...extra });
beforeEach(() => setLanguage('en'));

test('a pair reads done/total before the text, and the title adds its age (F5F62API-3)', () => {
  expect(progressLine([worker('a', { progress: PAIR })], NOW)).toEqual({ text: '6/11 · Task 6: the reducer rule', title: '6/11 · Task 6: the reducer rule · updated 10m ago' });
});

test('a text with no pair reads the text alone (F5F62API-3)', () => {
  expect(progressLine([worker('a', { progress: { text: 'Reviewing the diff', at: PAIR.at } })], NOW)?.text).toBe('Reviewing the diff');
});

test('with several live workers the newest wins; an empty worker and one with none are skipped; none at all is undefined (F5F62API-3)', () => {
  const newer: WorkerProgress = { text: 'Task 7', done: 7, total: 11, at: '2026-12-03T10:05:00.000Z' };
  const stale: WorkerProgress = { text: 'gone', at: '2026-12-03T10:09:00.000Z' };
  expect(progressLine([worker('a', { progress: PAIR }), worker('b', { progress: newer }), worker('c', { status: 'empty', progress: stale }), worker('d')], NOW)?.text).toBe('7/11 · Task 7');
  expect(progressLine([worker('a')], NOW)).toBeUndefined();
});
