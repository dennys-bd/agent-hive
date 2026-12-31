import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type MonitorSlotProps, useMonitorDock } from '@/components/monitor/monitor-dock';
import type { TaskActivity } from '@/lib/activities';
import { cancelOrganizing, finishOrganizing, readMonitorView, startOrganizing, updateMonitorView, withAutoPin, withoutPin } from '@/lib/monitor-view';
import { manyTasks, pin, setUpPanels, SLOT, tearDownPanels } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// fixar sozinho (#967), with activities in front: the dock is mounted under every view
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const Dock = (props: MonitorSlotProps) => useMonitorDock(props).center;
const as = (activity: TaskActivity, status: TaskActivity['status']): TaskActivity => ({ ...activity, status });
const turn = (isOn: boolean): void => act(() => updateMonitorView((view) => withAutoPin(view, isOn)));
const pinned = (): string[] => readMonitorView().pins.map(({ activity }) => activity);
/** Draws the first list and returns what sends the next one. */
function hear(first: readonly TaskActivity[]): (next: readonly TaskActivity[]) => void {
  const dock = (activities: readonly TaskActivity[]) => <Dock isShown={false} activities={activities} sideTab="files" {...SLOT} />;
  const { rerender } = render(dock(first));
  return (next) => rerender(dock(next));
}
const [one, two, three] = manyTasks(3);

test('a question and an approval that begin are pinned last; what already waited on the first list is not (#967)', () => {
  turn(true);
  pin('I9');
  const next = hear([as(one, 'waiting'), two, three]);
  expect(pinned()).toEqual(['I9']);
  next([as(one, 'approval'), as(two, 'waiting'), as(three, 'approval')]); // the first still needs the user: one need, not two
  expect(pinned()).toEqual(['I9', 'I2', 'I3']);
});

test('off, nothing is pinned, nor when it is turned on over what already waits (#967)', () => {
  const next = hear([one, two]);
  next([as(one, 'waiting'), two]);
  turn(true);
  next([as(one, 'waiting'), as(two, 'waiting')]);
  expect(pinned()).toEqual(['I2']);
});

test('one the user unpinned while it waits stays out until it stops and starts again, a list without it in between too (#967)', () => {
  turn(true);
  const next = hear([one]);
  next([as(one, 'waiting')]);
  act(() => updateMonitorView((view) => withoutPin(view, 'I1')));
  next([as(one, 'approval')]);
  next([]);
  next([as(one, 'waiting')]);
  expect(pinned()).toEqual([]);
  next([one]);
  next([as(one, 'waiting')]);
  expect(pinned()).toEqual(['I1']);
});

test('in organizar the stored switch decides: turned on there it acts after concluir, turned off there it still acts (#967)', () => {
  const next = hear([one, two, three]);
  act(startOrganizing);
  turn(true);
  next([as(one, 'waiting'), two, three]);
  expect(pinned()).toEqual([]);
  act(finishOrganizing);
  next([as(one, 'waiting'), as(two, 'waiting'), three]);
  expect(pinned()).toEqual(['I2']);
  act(startOrganizing);
  turn(false);
  next([as(one, 'waiting'), as(two, 'waiting'), as(three, 'waiting')]);
  act(cancelOrganizing);
  expect(pinned()).toEqual(['I2', 'I3']);
});
