import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ILinkHandler } from '@xterm/xterm';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { focusPanel, readMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView } from '@/lib/monitor-view';
import { readView, resetViewState } from '@/lib/view-state';
import { answer, asleepTask, liveTask, panel, press, S1, S2, setUpPanels, tearDownPanels, typedInto } from './monitor-panel-harness';
import { FakeTerminal } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// How the user moves the monitor's focus with the pointer and with Tab (#965)
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const regionOf = (n: number): HTMLElement => screen.getByRole('region', { name: `#${n} Task ${n}` });
// Two panels, both live, the first one focused with the keyboard
function two(): void {
  setPanelsInView(['I1', 'I2']);
  render(<>{panel(liveTask('I1', 'W1', S1))}{panel(liveTask('I2', 'W2', S2))}</>);
  answer('W1');
  answer('W2');
  act(() => focusPanel('I1'));
}

test('a click on a panel\'s title focuses it and gives its terminal the keyboard (#965)', async () => {
  const user = userEvent.setup();
  two();
  await user.click(screen.getByTitle('#2 Task 2'));
  press('x');
  expect(readMonitorFocus().focused).toBe('I2');
  expect([typedInto('W1'), typedInto('W2')]).toEqual([[], ['x']]);
});

test('the DOM focus on a chip of another panel focuses that panel and stays on the chip (#965)', () => {
  two();
  const { keysRequest } = readMonitorFocus();
  const chip = within(regionOf(2)).getByRole('button', { name: /22222222/ });
  act(() => chip.focus());
  expect(readMonitorFocus()).toMatchObject({ focused: 'I2', keysRequest });
  expect(regionOf(2)).toHaveClass('ring-2');
  expect(chip).toHaveFocus();
});

test('a click on the find field focuses its panel and leaves the keyboard in the field (#965)', async () => {
  const user = userEvent.setup();
  two();
  act(() => { FakeTerminal.all[1].press({ key: 'F3', code: 'F3' }); });
  const field = within(regionOf(2)).getByRole('textbox', { name: 'buscar' });
  act(() => focusPanel('I1'));
  const { keysRequest } = readMonitorFocus();
  await user.click(field);
  expect(readMonitorFocus()).toMatchObject({ focused: 'I2', keysRequest });
  expect(field).toHaveFocus();
});

test('a click inside the link confirm, a portal of the panel, neither moves the focus nor asks for the keyboard (#965)', async () => {
  const user = userEvent.setup();
  two();
  const handler = FakeTerminal.all[1].options.linkHandler as ILinkHandler;
  act(() => handler.activate(new MouseEvent('click'), 'https://example.com/a', { start: { x: 1, y: 1 }, end: { x: 10, y: 1 } }));
  const dialog = screen.getByRole('alertdialog', { name: 'Abrir link' });
  const before = readMonitorFocus();
  await user.click(within(dialog).getByText('Abrir link'));
  expect(readMonitorFocus()).toBe(before);
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
});

test('the head\'s pin pins the activity, kept across a restart, and gives its terminal the keyboard (#965)', async () => {
  const user = userEvent.setup();
  setPanelsInView(['I1', 'I2']);
  render(<>{panel(liveTask('I1', 'W1', S1))}{panel(liveTask('I2', 'W2', S2), { position: 2, isPinned: false })}</>);
  answer('W2');
  await user.click(screen.getByRole('button', { name: 'fixar #2 Task 2 no monitor' }));
  press('x');
  expect(typedInto('W2')).toEqual(['x']);
  const stored: unknown = JSON.parse(JSON.stringify(readView('monitor'))); // what the write posts for `monitor`, and GET /view-state answers
  resetViewState({ monitor: stored });
  expect(readMonitorView().pins).toEqual([{ activity: 'I2', size: '1x1' }]);
});

test('a panel says its key to a screen reader, the first nine only (#965)', () => {
  render(<>{panel(liveTask('I1', 'W1', S1), { position: 9 })}{panel(liveTask('I2', 'W2', S2), { position: 10 })}</>);
  expect(regionOf(1)).toHaveAttribute('aria-keyshortcuts', 'Alt+9');
  expect(regionOf(2)).not.toHaveAttribute('aria-keyshortcuts');
});

test('a click in a sleeping panel\'s terminal leaves the focus there, where copy and find are read (#965)', async () => {
  const user = userEvent.setup();
  setPanelsInView(['I1', 'I2']);
  render(<>{panel(liveTask('I1', 'W1', S1))}{panel(asleepTask('I2', S2, 'W2'))}</>);
  answer('W1');
  answer('W2');
  act(() => focusPanel('I1'));
  const terminal = regionOf(2).querySelector('textarea')!;
  await user.click(terminal);
  expect(readMonitorFocus().focused).toBe('I2');
  expect(terminal).toHaveFocus();
});
