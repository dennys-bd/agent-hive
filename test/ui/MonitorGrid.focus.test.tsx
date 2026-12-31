import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type MonitorSlotProps, useMonitorDock } from '@/components/monitor/monitor-dock';
import type { TaskActivity } from '@/lib/activities';
import { focusPanel, readMonitorFocus } from '@/lib/monitor-focus';
import { type MonitorFilter, updateMonitorView, withFilter, withoutPin } from '@/lib/monitor-view';
import { answer, drawn, grid, manyTasks, measure, NAV, pin, press, setUpPanels, tearDownPanels, typedInto } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// Who has the keyboard as the grid changes (#965)
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const show = (filter: MonitorFilter): void => act(() => updateMonitorView((view) => withFilter(view, filter)));
const waiting = (activity: TaskActivity): TaskActivity => ({ ...activity, status: 'waiting' });

test('on the first visit the first panel\'s terminal takes the keyboard, unless a field has it (#965)', () => {
  pin('I1', 'I2');
  const { unmount } = render(grid(manyTasks(2)));
  measure();
  answer('W1');
  press('a');
  expect(typedInto('W1')).toEqual(['a']);
  unmount();
  setUpPanels();
  render(<><input aria-label="campo" />{grid(manyTasks(2))}</>);
  const field = screen.getByRole('textbox', { name: 'campo' });
  act(() => field.focus());
  measure();
  expect(readMonitorFocus().focused).toBe('I1');
  expect(field).toHaveFocus();
});

test.each<[string, () => void]>([
  ['a filter', () => show('needsYou')],
  ['an unpin', () => act(() => updateMonitorView((view) => withoutPin(view, 'I2')))],
])('%s that hides the focused panel focuses the first in view, which does not take the keyboard (#965)', (_name, hide) => {
  const [one, two] = manyTasks(2);
  pin('I1', 'I2');
  render(grid([waiting(one), two]));
  measure();
  answer('W1');
  answer('W2');
  act(() => focusPanel('I2'));
  hide();
  expect(readMonitorFocus()).toMatchObject({ inView: ['I1'], focused: 'I1' });
  expect(screen.getByRole('region', { name: '#1 Task 1' })).toHaveClass('ring-2');
  press('x');
  expect(document.body).toHaveFocus();
  expect(typedInto('W1')).toEqual([]);
});

test('a change of filter that moves the focused panel leaves the keyboard in its terminal (#965)', () => {
  const [one, two] = manyTasks(2);
  pin('I1', 'I2');
  render(grid([one, waiting(two)]));
  measure();
  answer('W1');
  press('a');
  show('active');
  expect(drawn()).toEqual(['#2 Task 2', '#1 Task 1']);
  press('b');
  expect(typedInto('W1')).toEqual(['a', 'b']);
});

test('a pick from the empty state draws its panel with no new measure and gives it the keyboard (#965)', async () => {
  const user = userEvent.setup();
  render(grid(manyTasks(2)));
  measure();
  await user.click(screen.getByRole('button', { name: 'fixar atividade' }));
  await user.click(screen.getAllByRole('option')[1]);
  expect(drawn()).toEqual(['#2 Task 2']);
  answer('W2');
  await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 5); })); // Radix hands the focus back in a timer
  press('x');
  expect(typedInto('W2')).toEqual(['x']);
});

// The dock's keys over its real centre
const Dock = (props: MonitorSlotProps) => useMonitorDock(props).center;

test('Alt+7 focuses the seventh panel, brings it into sight and gives it the keyboard (#965)', () => {
  const intoView = vi.spyOn(Element.prototype, 'scrollIntoView');
  const activities = manyTasks(7);
  pin(...activities.map(({ task }) => task.item.itemId));
  render(<Dock isShown activities={activities} sideTab="files" workers={[]} fontFamily="ui-monospace, monospace" fileLinks={false} showTask={() => undefined} {...NAV} />);
  measure();
  answer('W7');
  intoView.mockClear();
  fireEvent.keyDown(window, { key: '7', code: 'Digit7', altKey: true });
  expect(readMonitorFocus().focused).toBe('I7');
  expect(intoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
  expect(intoView.mock.contexts[0]).toContainElement(screen.getByRole('region', { name: '#7 Task 7' }));
  press('x');
  expect(typedInto('W7')).toEqual(['x']);
});
