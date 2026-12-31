import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TaskActivity } from '@/lib/activities';
import { focusPanel, openPicker, readMonitorFocus, setExpanded } from '@/lib/monitor-focus';
import {
  cancelOrganizing, finishOrganizing, pinByItself, readIsOrganizing, readMonitorView, startOrganizing, updateMonitorView, withFilter, withSize,
} from '@/lib/monitor-view';
import { afterRadix, answer, asleepTask, attached, drawn, grid, manyTasks, measure, pin, press, S1, setUpPanels, tearDownPanels, typedInto } from './monitor-panel-harness';
import { FakeWebSocket } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// The monitor's panels in organizar (#967). jsdom does not enforce `inert`: the attribute is what is checked here, its effect in Chromium
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const region = (n: number): HTMLElement => screen.getByRole('region', { name: `#${n} Task ${n}` });
const handle = (n: number): HTMLElement => screen.getByRole('button', { name: new RegExp(`^mover #${n} Task ${n},`) });
const add = (): HTMLElement => screen.getByRole('button', { name: 'fixar atividade' });
const pinned = (): string => readMonitorView().pins.map(({ activity }) => activity).join(' ');
const tasks = (...numbers: number[]): string[] => numbers.map((n) => `#${n} Task ${n}`);
const enter = (): void => act(startOrganizing);
function draw(count: number, activities: readonly TaskActivity[] = manyTasks(count)): void {
  pin(...manyTasks(count).map(({ task }) => task.item.itemId));
  render(grid(activities));
  measure();
  for (let n = 1; n <= count; n += 1) if (attached().includes(`W${n}`)) answer(`W${n}`);
}

test('a panel in the mode: dashed, no status colour nor ring, its body inert, the handle, the sizes and the × in its head (#967)', () => {
  const [one, two] = manyTasks(2);
  draw(2, [{ ...one, status: 'waiting' }, two]);
  expect(region(1)).toHaveClass('ring-2', 'border-waiting');
  expect(region(1).querySelector('[inert]')).toBeNull();
  enter();
  expect(region(1)).toHaveClass('border-dashed', 'border-empty');
  expect(region(1)).not.toHaveClass('ring-2');
  expect(region(1)).not.toHaveClass('border-waiting');
  const body = region(1).querySelector('[inert]');
  expect(body).toHaveClass('opacity-45');
  expect(body).toContainElement(within(region(1)).getByRole('group', { name: 'sessão exibida' }));
  expect(body).toContainElement(region(1).querySelector('textarea'));
  expect(handle(1)).toHaveAccessibleName('mover #1 Task 1, 1 de 2');
  expect(handle(1)).toHaveAttribute('title', 'arraste ou use as setas');
  expect(within(region(1)).getByRole('group', { name: 'tamanho do painel' })).toHaveTextContent('1×12×11×22×2');
  expect(within(region(1)).getByRole('button', { name: 'desafixar #1 Task 1' })).toHaveAttribute('title', 'desafixar');
  expect(within(region(1)).queryByRole('button', { name: /^menu do painel/ })).not.toBeInTheDocument();
  expect(within(region(1)).queryByTitle('esperando você')).not.toBeInTheDocument();
});

test('in and out of the mode no socket is dialled again, and the keyboard goes to the handle and back to the terminal (#967)', () => {
  draw(2);
  act(() => focusPanel('I2'));
  press('a');
  enter();
  expect(handle(2)).toHaveFocus();
  act(cancelOrganizing);
  press('b');
  expect(typedInto('W2')).toEqual(['a', 'b']);
  enter();
  act(finishOrganizing);
  press('c');
  expect(typedInto('W2')).toEqual(['a', 'b', 'c']);
  expect(attached()).toEqual(['W1', 'W2']);
  expect(FakeWebSocket.all).toHaveLength(2);
});

test('entering collapses an expanded panel, and leaving does not expand it again (#967)', () => {
  draw(2);
  act(() => setExpanded(true));
  expect(region(2).closest('.hidden')).not.toBeNull();
  enter();
  expect(region(2).closest('.hidden')).toBeNull();
  act(cancelOrganizing);
  expect(readMonitorFocus().isExpanded).toBe(false);
});

test('only the pinned panels, whatever the filter, which is back on leaving (#967)', () => {
  pin('I2');
  updateMonitorView((view) => withFilter(view, 'active'));
  render(grid(manyTasks(3)));
  measure();
  expect(drawn()).toEqual(tasks(1, 2, 3));
  enter();
  expect(drawn()).toEqual(tasks(2));
  expect(handle(2)).toHaveFocus(); // the focused panel, #1, is not here
  act(cancelOrganizing);
  expect(drawn()).toEqual(tasks(1, 2, 3));
  expect(readMonitorView().filter).toBe('active');
});

test('the arrows move the panel one place and the handle keeps the keyboard; at the ends they do nothing (#967)', async () => {
  const user = userEvent.setup();
  draw(3);
  enter();
  const intoView = vi.spyOn(Element.prototype, 'scrollIntoView');
  await user.keyboard('{ArrowRight}');
  expect(drawn()).toEqual(tasks(2, 1, 3));
  expect(handle(1)).toHaveFocus();
  expect(handle(1)).toHaveAccessibleName('mover #1 Task 1, 2 de 3');
  expect(intoView.mock.contexts.at(-1)).toContainElement(region(1));
  await user.keyboard('{ArrowDown}{ArrowDown}');
  expect(pinned()).toBe('I2 I3 I1');
  await user.keyboard('{ArrowUp}{ArrowLeft}{ArrowLeft}');
  expect(pinned()).toBe('I1 I2 I3');
  expect(handle(1)).toHaveFocus();
  fireEvent.keyDown(handle(1), { key: 'ArrowRight', altKey: true });
  expect(pinned()).toBe('I1 I2 I3');
});

test('a size is picked in the panel\'s head, the current one pressed (#967)', async () => {
  const user = userEvent.setup();
  draw(1);
  enter();
  const size = (text: string): HTMLElement => within(region(1)).getByRole('button', { name: text });
  expect(size('1×1')).toHaveAttribute('aria-pressed', 'true');
  await user.click(size('2×1'));
  expect(readMonitorView().pins).toEqual([{ activity: 'I1', size: '2x1' }]);
  expect([size('1×1'), size('2×1')].map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
});

test('after a × the keyboard goes to the panel now in that place, else to the last one, else to the cell (#967)', async () => {
  const user = userEvent.setup();
  draw(3);
  enter();
  await user.click(screen.getByRole('button', { name: 'desafixar #2 Task 2' }));
  expect(handle(3)).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'desafixar #3 Task 3' }));
  expect(handle(1)).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'desafixar #1 Task 1' }));
  expect(drawn()).toEqual([]);
  expect(add()).toHaveFocus();
  act(cancelOrganizing);
  expect(drawn()).toEqual(tasks(1, 2, 3));
});

test('the cell is the grid\'s last child, in the first free cell, and may add a row (#967)', () => {
  draw(6);
  const scroller = region(1).parentElement!.parentElement!;
  expect(scroller.childElementCount).toBe(6);
  expect(scroller.style.gridTemplateRows).toMatch(/^repeat\(2, minmax/);
  enter();
  expect(scroller.lastElementChild).toContainElement(add());
  expect(scroller.style.gridTemplateRows).toBe('repeat(3, 330px)');
  act(cancelOrganizing);
  expect(scroller.style.gridTemplateRows).toMatch(/^repeat\(2, minmax/);
});

test('with no pin the cell is alone and has the keyboard; a pick adds the panel and focuses its handle (#967)', async () => {
  const user = userEvent.setup();
  render(grid(manyTasks(2)));
  measure();
  enter();
  expect(screen.queryByText('Nenhuma atividade fixada')).not.toBeInTheDocument();
  expect(add()).toHaveFocus();
  for (const n of [2, 1]) {
    await user.click(add());
    await user.click(screen.getAllByRole('option')[n - 1]);
    await afterRadix();
    expect(handle(n)).toHaveFocus();
  }
  expect(drawn()).toEqual(tasks(2, 1));
});

test('Escape closes the picker first and the mode stays; the next one leaves it (#967)', async () => {
  const user = userEvent.setup();
  draw(1);
  enter();
  await user.click(add());
  await user.keyboard('{Escape}');
  await afterRadix();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(readIsOrganizing()).toBe(true);
  await user.keyboard('{Escape}');
  expect(readIsOrganizing()).toBe(false);
});

test('a click on a panel asks for no keyboard, and one pinned by the Hive takes none (#967)', async () => {
  const user = userEvent.setup();
  draw(1, manyTasks(2));
  enter();
  const { keysRequest } = readMonitorFocus();
  await user.click(screen.getByTitle('#1 Task 1'));
  act(() => handle(1).focus());
  act(() => pinByItself(['I2']));
  expect(drawn()).toEqual(tasks(1, 2));
  expect(handle(1)).toHaveFocus();
  expect(readMonitorFocus().keysRequest).toBe(keysRequest);
});

test('the sleeping bar stays out of the inert body (#967)', () => {
  pin('I1');
  updateMonitorView((view) => withSize(view, 'I1', '2x2'));
  render(grid([asleepTask('I1', S1, 'W1')]));
  measure();
  enter();
  expect(screen.getByRole('button', { name: 'continuar' }).closest('[inert]')).toBeNull();
});

test('a held Escape closes the picker and no more, and one that leaves the mode does not reach the terminal it wakes (#967)', async () => {
  const user = userEvent.setup();
  draw(1);
  enter();
  await user.click(add());
  await user.keyboard('{Escape}');
  await afterRadix();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape', repeat: true });
  expect(readIsOrganizing()).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(readIsOrganizing()).toBe(false);
  expect(fireEvent.keyDown(document.activeElement!, { key: 'Escape', repeat: true })).toBe(false);
  fireEvent.keyUp(document.activeElement!, { key: 'Escape' });
  press('a');
  expect(typedInto('W1')).toEqual(['a']);
});

test('Enter held on concluir does not reach the terminal that takes the keyboard (#967)', async () => {
  const user = userEvent.setup();
  draw(1);
  act(() => focusPanel('I1'));
  enter();
  screen.getByRole('button', { name: 'concluir' }).focus();
  await user.keyboard('{Enter>}');
  expect(readIsOrganizing()).toBe(false);
  expect(fireEvent.keyDown(document.activeElement!, { key: 'Enter', repeat: true })).toBe(false);
  expect(typedInto('W1')).toEqual([]);
  await user.keyboard('{/Enter}');
});

test('entering closes an open command picker, and none opens in the mode, so none is there on the way out (#967, #973)', () => {
  draw(1);
  act(() => openPicker('I1'));
  enter();
  expect(readMonitorFocus().isPicking).toBe(false);
  act(() => openPicker('I1'));
  act(cancelOrganizing);
  expect(readMonitorFocus().isPicking).toBe(false);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
