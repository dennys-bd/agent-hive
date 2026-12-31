import { beforeEach, expect, test } from 'vitest';
import { setLanguage } from '@/i18n';
import { type Activity, activityKey, type ActivitySession, type LocalActivity, type TaskActivity } from '@/lib/activities';
import { byWorkspace, type MeasuredSection, maxHeight, resized, type RowStatus, rowStatus } from '@/lib/monitor-sidebar';
import { localPairOf, taskPairOf } from '../fixtures/work.js';
import { MONITOR_ACTIVITIES } from './monitor-fixtures.js';

beforeEach(() => setLanguage('pt'));

const open = (machine: number, daemon: number, activities: number): MeasuredSection[] => [
  { id: 'machine', height: machine }, { id: 'daemon', height: daemon }, { id: 'activities', height: activities },
];

test('a resize gives the section what it asks, holds the others as measured and leaves the last out (#969)', () => {
  const from = open(150, 120, 400);
  expect(resized(from, 'machine', 180.4)).toEqual([{ id: 'machine', height: 180 }, { id: 'daemon', height: 120 }]);
  expect(resized(from, 'daemon', 90)).toEqual([{ id: 'machine', height: 150 }, { id: 'daemon', height: 90 }]);
  expect(from).toEqual(open(150, 120, 400));
});

test('a resize stops at 60, at 560 and where the last open section is at 200 (#969)', () => {
  expect(resized(open(150, 120, 400), 'machine', 5)[0].height).toBe(60);
  expect(resized(open(150, 120, 400), 'machine', 2000)[0].height).toBe(350); // 150 + (400 - 200)
  expect(resized(open(150, 120, 900), 'machine', 2000)[0].height).toBe(560);
  expect(maxHeight(open(150, 120, 400), 'machine')).toBe(350);
});

test('with the last open section at 200 or under, a section only shrinks (#969)', () => {
  for (const last of [200, 140]) {
    expect(resized(open(150, 120, last), 'machine', 300)[0].height).toBe(150);
    expect(resized(open(150, 120, last), 'machine', 100)[0].height).toBe(100);
  }
});

test('the activities go by the workspace they run in, in the config\'s order, the local one first, one with only its local kept (#969)', () => {
  const keys = (activities: readonly Activity[]): unknown => byWorkspace(activities).map((g) => [g.workspace, g.activities.map(activityKey)]);
  expect(keys(MONITOR_ACTIVITIES)).toEqual([['hive', ['local/hive', 'I1', 'I2']], ['site', ['local/site', 'I3']]]);
  expect(keys(MONITOR_ACTIVITIES.filter((a) => a.kind === 'local'))).toEqual([['hive', ['local/hive']], ['site', ['local/site']]]);
});

const task = (over: Partial<TaskActivity>): TaskActivity => ({
  kind: 'task', ...taskPairOf('I9'), task: { item: { itemId: 'I9', id: '9', title: 'Task 9', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true },
  runs: [], sessions: [], status: 'empty', worker: false, ...over,
});
const REVIEW = { text: 'review', className: 'text-review', dot: 'bg-review' };
const CI = { text: 'esperando CI · 4/6', className: 'text-external', dot: 'bg-external' };

test('a task\'s row says its status, its word under an approval or an external wait, else asleep or stopped (#969)', () => {
  const says = (over: Partial<TaskActivity>): RowStatus => rowStatus(task(over));
  expect(says({ status: 'working' })).toEqual({ text: 'trabalhando', dot: 'bg-working', isPrOpen: false }); // with no session: a commands stage in flight
  expect(says({ status: 'waiting' })).toEqual({ text: 'esperando você', dot: 'bg-waiting', isPrOpen: false });
  expect(says({ status: 'backoff' })).toEqual({ text: 'aguardando', dot: 'bg-backoff', isPrOpen: false });
  expect(says({ status: 'approval', word: REVIEW })).toEqual({ text: 'review', dot: 'bg-review', isPrOpen: false });
  expect(says({ status: 'external', word: CI })).toEqual({ text: 'esperando CI · 4/6', dot: 'bg-external', isPrOpen: false });
  expect(says({ sleeping: true })).toEqual({ text: 'dormindo', dot: 'bg-empty', isPrOpen: false });
  expect(says({})).toEqual({ text: 'parada', dot: 'bg-empty', isPrOpen: false });
  expect(says({ status: 'approval', word: REVIEW, sleeping: true })).toEqual({ text: 'review · dormindo', dot: 'bg-review', isPrOpen: false });
});

test('a task working in a session says so (#969)', () => {
  const [working] = MONITOR_ACTIVITIES.filter((a) => activityKey(a) === 'I1');
  expect(rowStatus(working)).toEqual({ text: 'trabalhando', dot: 'bg-working', isPrOpen: false });
});

test('an open PR is told apart from the word, which stays asleep or stopped (#969)', () => {
  const word = { text: 'PR aberto', className: 'text-external' };
  expect(rowStatus(task({ isPrOpen: true, word, sleeping: true }))).toEqual({ text: 'dormindo', dot: 'bg-empty', isPrOpen: true });
  expect(rowStatus(task({ isPrOpen: true, word }))).toEqual({ text: 'parada', dot: 'bg-empty', isPrOpen: true });
});

test('a local activity\'s row says the most urgent of its sessions, else asleep or stopped (#969)', () => {
  const session = (ptyId: string, status: ActivitySession['status']): ActivitySession => ({ run: { ptyId, label: ptyId, kind: 'session' }, status });
  const local = (over: Partial<LocalActivity>): LocalActivity => ({ kind: 'local', ...localPairOf('hive'), workspace: 'hive', runs: [], sessions: [], kept: [], ...over });
  expect(rowStatus(local({ sessions: [session('a', 'working'), session('b', 'waiting')] }))).toEqual({ text: 'esperando você', dot: 'bg-waiting', isPrOpen: false });
  expect(rowStatus(local({ sleeping: true })).text).toBe('dormindo');
  expect(rowStatus(local({})).text).toBe('parada');
});
