import { afterEach, expect, test } from 'vitest';
import { SECTION_MAX, SECTION_MIN, SIDEBAR_DEFAULTS, clampHeight, entryCounts, lastOpen, needsYou, needsYouCounts, needsYouState, readTasksSidebar, withResize, withToggle, writeTasksSidebar } from '@/lib/tasks-sidebar';
import type { Activity, State, Task, TaskPr, WaitCondition, Worker } from '../../src/types';
import { activityIdOf, withWork } from '../fixtures/work';
import { readView, resetViewState } from '@/lib/view-state';
import { SIDEBAR_STATE } from './sidebar-fixtures.js';

const ALL_OPEN = { automation: false, tasks: false, sources: false, repos: false };
const stored = (value: unknown) => {
  resetViewState({ tasksSidebar: value });
  return readTasksSidebar();
};
afterEach(() => resetViewState()); // also drops writeTasksSidebar's pending post

test('nothing stored, or no plain object, reads as the defaults: every section open, 200 / 150 / 200 / 240 (#572)', () => {
  resetViewState();
  expect(readTasksSidebar()).toEqual({ closed: ALL_OPEN, heights: { automation: 200, tasks: 150, sources: 200, repos: 240 } });
  for (const value of [null, 3, 'open', [ALL_OPEN]]) expect(stored(value)).toEqual(SIDEBAR_DEFAULTS);
});

test('each field is read on its own: a bad flag or height falls back alone, a height outside 60–560 is clamped (#572)', () => {
  const view = stored({ closed: { automation: true, tasks: 'yes' }, heights: { automation: 20, tasks: 900, sources: Number.NaN, repos: '240' } });
  expect(view).toEqual({ closed: { ...ALL_OPEN, automation: true }, heights: { automation: 60, tasks: 560, sources: 200, repos: 240 } });
  expect(stored({ closed: 'x', heights: [] })).toEqual(SIDEBAR_DEFAULTS);
  expect([clampHeight(SECTION_MIN - 1), clampHeight(300), clampHeight(SECTION_MAX + 1)]).toEqual([60, 300, 560]);
});

test('writeTasksSidebar puts the whole value under tasksSidebar and readTasksSidebar round-trips it (#572)', () => {
  resetViewState();
  const view = { closed: { ...ALL_OPEN, tasks: true }, heights: { automation: 120, tasks: 150, sources: 300, repos: 240 } };
  writeTasksSidebar(view);
  expect(readView('tasksSidebar')).toEqual(view);
  expect(readTasksSidebar()).toEqual(view);
});

test('lastOpen is the last section not closed, none when every one is (#572)', () => {
  const view = (closed: Partial<typeof ALL_OPEN>) => ({ ...SIDEBAR_DEFAULTS, closed: { ...ALL_OPEN, ...closed } });
  expect(lastOpen(view({}))).toBe('repos');
  expect(lastOpen(view({ repos: true, sources: true }))).toBe('tasks');
  expect(lastOpen(view({ automation: true, tasks: true, sources: true, repos: true }))).toBeUndefined();
});

test('withResize clamps and withToggle flips, each returning a new view and leaving its input as it was (#572)', () => {
  const before = structuredClone(SIDEBAR_DEFAULTS);
  const resized = withResize(SIDEBAR_DEFAULTS, 'tasks', 999);
  const toggled = withToggle(SIDEBAR_DEFAULTS, 'sources');
  expect(resized).toEqual({ ...before, heights: { ...before.heights, tasks: 560 } });
  expect(toggled).toEqual({ ...before, closed: { ...before.closed, sources: true } });
  expect(withToggle(toggled, 'sources')).toEqual(before);
  expect([resized === SIDEBAR_DEFAULTS, toggled === SIDEBAR_DEFAULTS]).toEqual([false, false]);
  expect(SIDEBAR_DEFAULTS).toEqual(before);
});

test('entryCounts: every task, each flow\'s, the ones in no flow; needsYou counts waiting and approval apart; sourcesOff is not read (#572, #1128)', () => {
  const n = (waiting: number, approval: number) => ({ waiting, approval });
  const expected = {
    all: { total: 5, needsYou: n(1, 2) },
    flows: { build: { total: 1, needsYou: n(0, 1) }, ship: { total: 2, needsYou: n(1, 0) } },
    outside: { total: 2, needsYou: n(0, 1) },
  };
  resetViewState();
  expect(entryCounts(SIDEBAR_STATE)).toEqual(expected);
  resetViewState({ flowView: { sourcesOff: ['roadmap', 'notes', 'hive'] } });
  expect(entryCounts(SIDEBAR_STATE)).toEqual(expected); // decision 10: the display options filter only the center
});

// One task in build's dev stage (#1128); withWork writes its live activity and record: the approval is the activity's, the PRs the record's
const ONE: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const OPEN: TaskPr[] = [{ url: 'https://github.com/acme/docs/pull/1', state: 'open' }];
const APPROVAL: Partial<Activity> = { approval: { since: '2026-12-09T10:00:00.000Z' } };
const one = (work: Partial<Activity>, prs: TaskPr[] = [], status?: Worker['status']): State => withWork(
  { ...SIDEBAR_STATE, tasks: [ONE], workers: status === undefined ? [] : [{ id: 'w1', status, activityId: activityIdOf('I1'), runId: 'R1' }], activities: [], activityRecords: [] },
  'I1', work, { prs },
);

test('needsYouState: a session asking is waiting, an approval approval, an open PR or not; an open PR alone or a working session asks nothing (#1128)', () => {
  expect(needsYouState(ONE, one({}, [], 'waiting'))).toBe('waiting');
  expect(needsYouState(ONE, one(APPROVAL))).toBe('approval');
  expect(needsYouState(ONE, one(APPROVAL, OPEN))).toBe('approval');
  expect(needsYouState(ONE, one({ stopped: true }, OPEN))).toBeUndefined(); 
  expect(needsYouState(ONE, one(APPROVAL, [], 'working'))).toBeUndefined(); // the session is where the user answers
  expect([needsYou(ONE, one(APPROVAL, OPEN)), needsYou(ONE, one({ stopped: true }, OPEN))]).toEqual([true, false]);
});

test('needsYouCounts counts each status apart; none on no task (#1128)', () => {
  expect(needsYouCounts(SIDEBAR_STATE.tasks, SIDEBAR_STATE)).toEqual({ waiting: 1, approval: 2 });
  expect(needsYouCounts([ONE], one(APPROVAL, OPEN))).toEqual({ waiting: 0, approval: 1 });
  expect(needsYouCounts([], SIDEBAR_STATE)).toEqual({ waiting: 0, approval: 0 });
});

test('a wait counts only once the approval is all it misses, open PR or not; an external wait and a merging approval count for none (#1189, #1268)', () => {
  const since = '2026-12-09T10:00:00.000Z';
  const waiting: Task = { ...ONE, stage: 'wait' };
  const inWait = (work: Partial<Activity>, prs: TaskPr[] = []): State => {
    const state = one(work, prs);
    return { ...state, tasks: [waiting], stages: [...state.stages, { name: 'wait', from: {}, action: 'wait', conditions: ['approval', 'ci'] }] };
  };
  const at = (...passed: WaitCondition[]): Partial<Activity> => ({ wait: { stage: 'wait', since, passed } });
  for (const prs of [[], OPEN]) {
    expect(needsYouCounts([waiting], inWait({ ...APPROVAL, ...at() }, prs))).toEqual({ waiting: 0, approval: 0 });
    expect(needsYouCounts([waiting], inWait({ ...APPROVAL, ...at('ci') }, prs))).toEqual({ waiting: 0, approval: 1 });
    expect(needsYouCounts([waiting], inWait(at('approval'), prs))).toEqual({ waiting: 0, approval: 0 });
  }
  expect(needsYouCounts([ONE], one({ approval: { since, merge: { state: 'running', prs: [] } } }, OPEN))).toEqual({ waiting: 0, approval: 0 });
});
