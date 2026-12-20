// .tsx without JSX: vitest.config.ts only picks test/ui/**/*.test.tsx
import { beforeEach, expect, test } from 'vitest';
import { statusTone, statusWord } from '@/components/DetailSections';
import { setLanguage } from '@/i18n';
import { stateWord } from '@/lib/state-word';
import type { Activity, Stage, Task, TaskPr } from '../../src/types';
import { taskPairOf } from '../fixtures/work';

// A task's word outside the card (#1268): the list, the tree, the project table, the worktrees and the details read this one.
const since = '2026-12-20T10:00:00.000Z';
const TASK: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'wait', boardColumn: '', auto: true };
const STAGES: Stage[] = [{ name: 'wait', from: {}, action: 'wait', conditions: ['approval', 'ci'] }];
const OPEN: TaskPr[] = [{ url: 'https://github.com/acme/r/pull/1', state: 'open' }];
const stateOf = (work: Partial<Activity>, prs: TaskPr[] = []) => {
  const { activity, record } = taskPairOf('I1', work, { prs });
  return { workers: [], activities: [activity], activityRecords: [record], stages: STAGES };
};
const WAIT: Partial<Activity> = { wait: { stage: 'wait', since, passed: [] } };
const ci = (extra: object) => ({ ci: { stage: 'wait', since, reran: [], ...extra } });

beforeEach(() => setLanguage('en'));

test('an external wait says what it waits for in light blue, red once its CI failed (#1268)', () => {
  expect(stateWord(TASK, stateOf({ ...WAIT, ...ci({ done: 4, total: 6 }) }))).toEqual({
    text: 'waiting for CI · 4/6', title: 'CI: 4 of 6 checks done, 2 still running', className: 'text-external', dot: 'bg-external',
  });
  expect(stateWord(TASK, stateOf({ ...WAIT, ...ci({ noRerun: true }) }))).toMatchObject({ text: 'CI failed', className: 'text-destructive', dot: 'bg-destructive' });
});

test('an approval left alone is review in dark blue; a merging one says how far it is in light blue (#1240, #1268)', () => {
  expect(stateWord(TASK, stateOf({ approval: { since } }))).toEqual({ text: 'review', className: 'text-review', dot: 'bg-review' });
  const merging = stateWord(TASK, stateOf({ approval: { since, merge: { state: 'running', prs: [{ url: 'https://github.com/acme/r/pull/1', method: 'squash', head: 'a'.repeat(40), state: 'merging' }] } } }));
  expect([merging.className, merging.dot]).toEqual(['text-external', 'bg-external']);
});

test('an idle task with an open PR says PR open, with no dot; with none it has its own state (#1268)', () => {
  expect(stateWord(TASK, stateOf({ stopped: true }, OPEN))).toEqual({ text: 'PR open', className: 'text-external' });
  expect(stateWord(TASK, stateOf({ stopped: true }))).toEqual({ text: 'empty', className: 'text-muted-foreground', dot: 'bg-empty' });
});

test('a refused merge is said in red, as the card says it; the status box keeps review, its list saying what stopped (#1240, #1268)', () => {
  const refused = stateOf({ approval: { since, merge: { state: 'refused', prs: [{ url: 'https://github.com/acme/r/pull/1', method: 'squash', head: 'a'.repeat(40), state: 'refused', refusal: 'conflict' }] } } });
  expect(stateWord(TASK, refused)).toEqual({ text: 'merge refused', className: 'text-destructive', dot: 'bg-destructive' });
  expect([statusWord(TASK, refused, 0), statusTone(TASK, refused)]).toEqual(['review', 'text-review']);
});
