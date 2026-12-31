import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TaskActivity } from '@/lib/activities';
import { focusPanel, readMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { type MonitorFilter, updateMonitorView, withFilter } from '@/lib/monitor-view';
import { answer, attached, drawn, grid, layOut, manyTasks, measure, pin, setUpPanels, sizesOf, tearDownPanels } from './monitor-panel-harness';
import { FakeWebSocket } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// Which panels the monitor's grid draws, and what it tells the focus store (#965)
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const show = (filter: MonitorFilter): void => act(() => updateMonitorView((view) => withFilter(view, filter)));
const as = (activity: TaskActivity, status: TaskActivity['status']): TaskActivity => ({ ...activity, status });
const keysOf = (count: number): string[] => manyTasks(count).map(({ task }) => task.item.itemId);

test('nothing mounts and nothing is published before the first measure, and the stored focus outlives a visit elsewhere (#965)', () => {
  const activities = manyTasks(2);
  pin('I1', 'I2');
  const { rerender } = render(grid(activities));
  expect(drawn()).toEqual([]);
  expect(readMonitorFocus().inView).toEqual([]);
  measure();
  expect(drawn()).toEqual(['#1 Task 1', '#2 Task 2']);
  act(() => focusPanel('I2'));
  rerender(grid(activities, { isShown: false }));
  expect(drawn()).toEqual([]);
  rerender(grid(activities));
  expect(drawn()).toEqual([]);
  expect(readMonitorFocus()).toMatchObject({ inView: ['I1', 'I2'], focused: 'I2' });
  measure();
  expect(readMonitorFocus()).toMatchObject({ inView: ['I1', 'I2'], focused: 'I2' });
});

test('a filter with nothing to show publishes the empty list at once and draws its state (#965)', () => {
  setPanelsInView(['I1']);
  render(grid([]));
  expect(readMonitorFocus().inView).toEqual([]);
  expect(screen.getByText('Nenhuma atividade fixada')).toBeInTheDocument();
  show('active');
  expect(screen.getByText('Nenhuma atividade ativa')).toBeInTheDocument();
  show('needsYou');
  expect(screen.getByText('Nada precisa de você agora')).toBeInTheDocument();
});

test('six pinned panels are all in sight; of seven one is below until the grid scrolls to its end (#965)', () => {
  pin(...keysOf(6));
  render(grid(manyTasks(7)));
  measure();
  expect(screen.getByText('6 fixadas')).toBeInTheDocument();
  pin('I7');
  expect(screen.getByText('7 fixadas · 1 abaixo')).toBeInTheDocument();
  const scroller = screen.getByRole('region', { name: '#1 Task 1' }).parentElement!.parentElement!;
  scroller.scrollTop = 238; // three rows of 330px, two gaps and the padding, less the 800px in sight
  fireEvent.scroll(scroller);
  expect(screen.getByText('7 fixadas')).toBeInTheDocument();
});

test('all active: most urgent first as the filter is entered, then no status moves a panel; coming back settles it again (#965)', () => {
  const [one, two, three] = manyTasks(3);
  show('active');
  const { rerender } = render(grid([one, as(two, 'waiting')]));
  measure();
  expect(drawn()).toEqual(['#2 Task 2', '#1 Task 1']);
  const later = [as(one, 'waiting'), two, as(three, 'waiting')];
  rerender(grid(later));
  expect(drawn()).toEqual(['#2 Task 2', '#1 Task 1', '#3 Task 3']);
  expect(readMonitorFocus().inView).toEqual(['I2', 'I1', 'I3']);
  rerender(grid(later, { isShown: false }));
  rerender(grid(later));
  measure();
  expect(drawn()).toEqual(['#1 Task 1', '#3 Task 3', '#2 Task 2']);
});

test('a panel both filters show keeps its socket across the change (#965)', () => {
  const [one, two] = manyTasks(2);
  pin('I1', 'I2');
  render(grid([as(one, 'waiting'), two]));
  measure();
  expect(attached()).toEqual(['W1', 'W2']);
  show('needsYou');
  expect(drawn()).toEqual(['#1 Task 1']);
  expect(attached()).toEqual(['W1']);
  expect(FakeWebSocket.all).toHaveLength(2);
});

test('the pin in a panel\'s head pins it where it is, and the pin goes away (#965)', async () => {
  const user = userEvent.setup();
  const [one, two] = manyTasks(2);
  pin('I1');
  show('active');
  render(grid([one, as(two, 'waiting')]));
  measure();
  expect(screen.queryByRole('button', { name: 'fixar #1 Task 1 no monitor' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'fixar #2 Task 2 no monitor' }));
  expect(screen.queryByRole('button', { name: 'fixar #2 Task 2 no monitor' })).not.toBeInTheDocument();
  expect(drawn()).toEqual(['#2 Task 2', '#1 Task 1']);
  expect(screen.getByText('2 fixadas · 1 esperando você')).toBeInTheDocument();
});

test('a panel posts its grid once, at the width it was drawn at (#965)', () => {
  pin('I1');
  render(grid(manyTasks(1)));
  measure();
  answer('W1');
  layOut();
  layOut();
  expect(sizesOf('W1')).toHaveLength(1);
});

test('one column keeps 300px and the grid scrolls sideways; with more, neither (#968)', () => {
  pin('I1', 'I2');
  render(grid(manyTasks(2)));
  measure(280);
  const scroller = screen.getByRole('region', { name: '#1 Task 1' }).parentElement!.parentElement!;
  expect(scroller.style.gridTemplateColumns).toBe('repeat(1, minmax(300px, 1fr))');
  expect(scroller).toHaveClass('overflow-x-auto');
  measure(1400);
  expect(scroller.style.gridTemplateColumns).toMatch(/^repeat\([2-4], minmax\(0(px)?, 1fr\)\)$/);
  expect(scroller).toHaveClass('overflow-x-hidden');
});
