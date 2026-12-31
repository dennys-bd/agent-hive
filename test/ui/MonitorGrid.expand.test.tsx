import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TaskActivity } from '@/lib/activities';
import { focusPanel, readMonitorFocus } from '@/lib/monitor-focus';
import { type MonitorFilter, updateMonitorView, withFilter, withoutPin } from '@/lib/monitor-view';
import { answer, attached, drawn, grid, KEYS, layOut, manyTasks, measure, pin, press, setUpPanels, sizesOf, tearDownPanels, typedInto } from './monitor-panel-harness';
import { FakeFitAddon } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// The expanded panel (#966): the focused one, alone in the grid while the others stay mounted
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const inSight = (): string[] => [...document.querySelectorAll('section[aria-keyshortcuts]')]
  .filter((section) => section.closest('.hidden') === null).map((section) => section.getAttribute('aria-label') ?? '');
const back = (): HTMLElement | null => screen.queryByRole('button', { name: 'voltar à grade' });
const toggle = (): void => { fireEvent.keyDown(document.activeElement ?? document.body, KEYS.expand); };
const show = (filter: MonitorFilter): void => act(() => updateMonitorView((view) => withFilter(view, filter)));
const ALL = ['#1 Task 1', '#2 Task 2', '#3 Task 3'];
function drawThree(activities: TaskActivity[] = manyTasks(3)): void {
  pin('I1', 'I2', 'I3');
  render(grid(activities));
  measure();
  for (const ptyId of ['W1', 'W2', 'W3']) answer(ptyId);
}

test('the key fills the grid with the focused panel; every socket stays, and a hidden terminal posts no size (#966)', () => {
  drawThree();
  const sizes = sizesOf('W2').length;
  toggle();
  expect(inSight()).toEqual(['#1 Task 1']);
  expect(drawn()).toEqual(ALL); // mounted, in the same order
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.closest('.hidden') === null ? 1400 : 0; });
  const fit = vi.spyOn(FakeFitAddon.prototype, 'fit');
  layOut();
  expect(fit).toHaveBeenCalledTimes(1); // the shown one alone: a hidden terminal is never fitted, so it has no size to post
  expect(attached()).toEqual(['W1', 'W2', 'W3']);
  expect(sizesOf('W2')).toHaveLength(sizes);
  const cell = screen.getByRole('region', { name: '#1 Task 1' }).parentElement!;
  expect(cell.parentElement!.style.gridTemplateColumns).toBe('repeat(1, minmax(300px, 1fr))'); // the lone column's minimum (#968)
  expect(cell.parentElement!).toHaveClass('overflow-x-auto');
  toggle();
  expect(inSight()).toEqual(ALL);
});

test('a focus on another panel moves the expansion to it, with the keyboard (#966)', () => {
  drawThree();
  toggle();
  act(() => focusPanel('I2'));
  expect(inSight()).toEqual(['#2 Task 2']);
  press('b');
  expect(typedInto('W2')).toEqual(['b']);
});

test('voltar à grade, on the expanded panel alone, brings the grid back and leaves the keyboard in its terminal (#966)', async () => {
  const user = userEvent.setup();
  drawThree();
  expect(back()).not.toBeInTheDocument();
  toggle();
  expect(back()).toHaveTextContent('voltar à gradeCtrl+Alt+Shift+Enter');
  await user.click(back()!);
  expect(inSight()).toEqual(ALL);
  expect(back()).not.toBeInTheDocument();
  press('a');
  expect(typedInto('W1')).toEqual(['a']);
});

test('an unpin under fixadas and a filter that hides the panel bring the grid back; a filter that keeps it does not (#966)', () => {
  const [one, two, three] = manyTasks(3);
  drawThree([one, two, { ...three, status: 'waiting' }]);
  toggle();
  show('active');
  expect(inSight()).toEqual(['#1 Task 1']);
  act(() => updateMonitorView((view) => withoutPin(view, 'I1')));
  expect(inSight()).toEqual(['#1 Task 1']); // still in view under "todas ativas"
  show('needsYou');
  expect(inSight()).toEqual(['#3 Task 3']);
  expect(readMonitorFocus().isExpanded).toBe(false);
  show('pinned');
  act(() => focusPanel('I2'));
  toggle();
  act(() => updateMonitorView((view) => withoutPin(view, 'I2')));
  expect(inSight()).toEqual(['#3 Task 3']);
  expect(back()).not.toBeInTheDocument();
});

test('nothing is counted as below while a panel is expanded (#966)', () => {
  const activities = manyTasks(7);
  pin(...activities.map(({ task }) => task.item.itemId));
  render(grid(activities));
  measure();
  expect(screen.getByText('7 fixadas · 1 abaixo')).toBeInTheDocument();
  toggle();
  expect(screen.getByText('7 fixadas')).toBeInTheDocument();
});
