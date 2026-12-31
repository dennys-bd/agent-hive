import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MonitorPanelProps } from '@/components/monitor/MonitorPanel';
import type { TaskActivity } from '@/lib/activities';
import { focusPanel, readMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';
import {
  afterRadix, answer, asleepTask, drawn, grid, KEYS, liveTask, manyTasks, measure, panel, pin, posts, press, S1, S2, serve, setUpPanels, taskOf, tearDownPanels, typedInto,
} from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));
vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }) }));

// The panel's ⋯ (#966)
beforeEach(() => {
  setUpPanels();
  serve(() => ({ body: { ok: true, ptyId: 'W9' } }));
  setPanelsInView(['I1']);
});
afterEach(() => {
  setShortcuts({});
  tearDownPanels();
});

const trigger = (n = 1): HTMLElement => screen.getByRole('button', { name: `menu do painel de #${n} Task ${n}`, hidden: true });
// Radix's DropdownMenu opens from the keyboard under jsdom
async function openMenu(n = 1): Promise<HTMLElement[]> {
  act(() => trigger(n).focus());
  await userEvent.setup().keyboard('{Enter}');
  return screen.findAllByRole('menuitem');
}
const item = (name: RegExp): HTMLElement => screen.getByRole('menuitem', { name });
const live = liveTask('I1', 'W1', S1);
const OPEN = 'abrir em atividadesCtrl+Shift+Enter';
const EXPAND = 'expandirCtrl+Alt+Shift+Enter';
const SLEEP = 'dormirCtrl+Shift+.';

test.each<[string, TaskActivity, Partial<MonitorPanelProps>, string[], number]>([
  ['pinned', live, {}, [OPEN, EXPAND, 'tamanho', 'desafixar', SLEEP], 2],
  ['not pinned', live, { isPinned: false }, [OPEN, EXPAND, SLEEP], 1],
  ['asleep', asleepTask('I1', S1, 'W1'), {}, [OPEN, EXPAND, 'tamanho', 'desafixar', 'continuar'], 2],
  ['expanded', live, { isExpanded: true }, [OPEN, 'voltar à gradeCtrl+Alt+Shift+Enter', 'tamanho', 'desafixar', SLEEP], 2],
])('the items of a panel that is %s (#966)', async (_name, activity, props, items, separators) => {
  render(panel(activity, props));
  expect((await openMenu()).map((one) => one.textContent)).toEqual(items);
  expect(screen.getAllByRole('separator')).toHaveLength(separators);
});

test('with nothing to show dormir is off, and a key turned off leaves no hint (#966)', async () => {
  setShortcuts({ monitorSleep: null });
  render(panel(taskOf('I1')));
  const items = await openMenu();
  expect(items.at(-1)).toHaveTextContent(/^dormir$/);
  expect(items.at(-1)).toHaveAttribute('data-disabled');
});

test('Escape gives the focus back to the ⋯, a pick to the terminal, and the three keys are off meanwhile (#966)', async () => {
  const user = userEvent.setup();
  render(panel(live));
  answer('W1');
  const [first] = await openMenu();
  for (const init of Object.values(KEYS)) expect(fireEvent.keyDown(first, init)).toBe(true);
  await user.keyboard('{Escape}');
  await afterRadix();
  expect(trigger()).toHaveFocus();
  expect([posts(), readMonitorFocus().isExpanded]).toEqual([[], false]);
  await openMenu();
  fireEvent.click(item(/^expandir/));
  await afterRadix();
  expect(readMonitorFocus().isExpanded).toBe(true);
  press('x');
  expect(typedInto('W1')).toEqual(['x']);
});

test('abrir, dormir and continuar do what the keys and the bar do (#966)', async () => {
  const openRun = vi.fn();
  const { rerender } = render(panel(live, { openRun }));
  await openMenu();
  fireEvent.click(item(/^abrir/));
  expect(openRun).toHaveBeenCalledExactlyOnceWith('I1', 'W1');
  await afterRadix();
  await openMenu();
  fireEvent.click(item(/^dormir/));
  await waitFor(() => expect(posts()).toEqual(['/ptys/W1/stop']));
  await afterRadix();
  rerender(panel(asleepTask('I1', S1, 'W1'), { openRun }));
  await openMenu();
  fireEvent.click(item(/^continuar/));
  await waitFor(() => expect(posts()).toEqual(['/ptys/W1/stop', `/activities/a-I1/sessions/${S1}/open`]));
});

test('continuar from the ⋯ of an unfocused panel, opened with the mouse, brings the focus and the keyboard to it (#966)', async () => {
  setPanelsInView(['I1', 'I2']);
  focusPanel('I2');
  const second = liveTask('I2', 'W2', S2);
  const { rerender } = render(<>{panel(asleepTask('I1', S1, 'W1'))}{panel(second)}</>);
  answer('W2');
  fireEvent.pointerDown(trigger(), { button: 0 }); // alone: Radix cancels it, and a browser then moves no focus, which user.click would
  fireEvent.click(await screen.findByRole('menuitem', { name: /^continuar/ }));
  await afterRadix();
  await waitFor(() => expect(readMonitorView().shown.I1?.ptyId).toBe('W9'));
  rerender(<>{panel(liveTask('I1', 'W9', S1))}{panel(second)}</>);
  answer('W9');
  press('x');
  expect([typedInto('W9'), typedInto('W2')]).toEqual([['x'], []]);
});

test('tamanho has the four sizes on the panel\'s own; a pick goes to the pin and changes the cell; desafixar takes the panel out (#966)', async () => {
  const user = userEvent.setup();
  pin('I1', 'I2');
  render(grid(manyTasks(2)));
  measure();
  await openMenu();
  act(() => item(/^tamanho/).focus());
  await user.keyboard('{ArrowRight}');
  const sizes = await screen.findAllByRole('menuitemradio');
  expect(sizes.map((one) => [one.textContent, one.getAttribute('aria-checked')])).toEqual([['1×1', 'true'], ['2×1', 'false'], ['1×2', 'false'], ['2×2', 'false']]);
  fireEvent.click(sizes[1]);
  await afterRadix();
  expect(readMonitorView().pins).toEqual([{ activity: 'I1', size: '2x1' }, { activity: 'I2', size: '1x1' }]);
  expect(screen.getByRole('region', { name: '#1 Task 1' }).parentElement!.style.gridColumn).toBe('1 / span 2');
  await openMenu();
  fireEvent.click(item(/^desafixar/));
  await afterRadix();
  expect(drawn()).toEqual(['#2 Task 2']);
});
