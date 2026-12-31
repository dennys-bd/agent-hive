import { act } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openInActivities } from '@/components/monitor/open-in-activities';
import type { Activity } from '@/lib/activities';
import { updateMonitorView, withShown } from '@/lib/monitor-view';
import { resetViewState } from '@/lib/view-state';
import { asleepTask, liveTask, localOf, runOf, S1, S2, sessionOf, taskOf, terminalOf } from './monitor-panel-harness';

// What opens in the activities view for a panel (#968): the session it shows
const openActivity = vi.fn();
const openRun = vi.fn();
const fetchMock = vi.fn(async () => new Response('{"ok":true}'));
beforeEach(() => {
  resetViewState();
  for (const spy of [openActivity, openRun, fetchMock]) spy.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const captured = runOf('W1', { terminalId: 'T1' });
test.each<[string, Activity, string]>([
  ['a live session: its run', liveTask('I1', 'W1', S1), 'W1'],
  ['a captured session: its terminal\'s pty', taskOf('I1', { runs: [captured], sessions: [{ session: sessionOf(S1), run: captured, status: 'working' }], terminals: [terminalOf('T1', { runId: 'W1' })] }), 'T1'],
  ['a sleeping session: its sleeping run', asleepTask('I1', S1, 'W1'), 'W1'],
  ['a sleeping terminal: its own pty', taskOf('I1', { terminals: [terminalOf('T1', { asleep: true })] }), 'T1'],
])('%s, and nothing is continued or woken (#968)', (_name, activity, ptyId) => {
  openInActivities(activity, { openActivity, openRun });
  expect(openRun).toHaveBeenCalledExactlyOnceWith('I1', ptyId);
  expect(openActivity).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each<[string, Activity, string]>([
  ['a kept session whose run is gone', asleepTask('I1', S1), 'I1'],
  ['an activity with no session', localOf(), 'local/hive'],
])('%s opens the activity alone (#968)', (_name, activity, key) => {
  openInActivities(activity, { openActivity, openRun });
  expect(openActivity).toHaveBeenCalledExactlyOnceWith(key);
  expect(openRun).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('the session picked in the panel is the one that opens (#968)', () => {
  const [first, second] = [runOf('W1'), runOf('W2')];
  const activity = taskOf('I1', { runs: [first, second], sessions: [{ session: sessionOf(S1), run: first, status: 'working' }, { session: sessionOf(S2), run: second, status: 'working' }] });
  act(() => updateMonitorView((view) => withShown(view, 'I1', { ptyId: 'W2', sessionId: S2 })));
  openInActivities(activity, { openActivity, openRun });
  expect(openRun).toHaveBeenCalledExactlyOnceWith('I1', 'W2');
});
