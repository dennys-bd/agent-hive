import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MonitorPanelProps } from '@/components/monitor/MonitorPanel';
import type { Activity, TaskActivity } from '@/lib/activities';
import { focusPanel, readMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';
import { WorkspaceCommandsContext } from '@/lib/workspace-commands';
import {
  afterRadix, answer, asks, asleepTask, drawn, grid, KEYS, liveTask, localOf, manyTasks, measure, panel, pin, posts, press, S1, S2, serve, setUpPanels, taskOf, tearDownPanels,
  typedInto,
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

const RUN = 'executar';

test.each<[string, TaskActivity, Partial<MonitorPanelProps>, string[], number]>([
  ['pinned', live, {}, [OPEN, EXPAND, RUN, 'tamanho', 'desafixar', SLEEP], 2],
  ['not pinned', live, { isPinned: false }, [OPEN, EXPAND, RUN, SLEEP], 2],
  ['asleep', asleepTask('I1', S1, 'W1'), {}, [OPEN, EXPAND, RUN, 'tamanho', 'desafixar', 'continuar'], 2],
  ['expanded', live, { isExpanded: true }, [OPEN, 'voltar à gradeCtrl+Alt+Shift+Enter', RUN, 'tamanho', 'desafixar', SLEEP], 2],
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

const COMMANDS = { hive: ['hive test', 'seed'] };
const withCommands = (children: ReactNode) => <WorkspaceCommandsContext.Provider value={COMMANDS}>{children}</WorkspaceCommandsContext.Provider>;
const onDisk = (activity: TaskActivity): TaskActivity => ({ ...activity, activity: { ...activity.activity, worktree: '/wt' } });
async function openRunMenu(n = 1): Promise<HTMLElement> {
  await openMenu(n);
  fireEvent.click(item(/^executar$/));
  return (await screen.findByRole('menuitem', { name: /^outro comando…/ })).closest<HTMLElement>('[role="menu"]')!;
}
const field = (): HTMLElement | null => screen.queryByRole('combobox', { name: 'comando' });

test.each<[string, Activity, string, string]>([
  ['a task', onDisk(live), 'I1', 'na worktree de #1'],
  ['a local activity', localOf(), 'local/hive', 'no checkout de hive'],
])('executar on %s says where, then the workspace\'s commands and outro comando… (#973)', async (_name, activity, key, where) => {
  setPanelsInView([key]);
  render(withCommands(panel(activity)));
  act(() => screen.getByRole('button', { name: /^menu do painel de/ }).focus());
  await userEvent.setup().keyboard('{Enter}');
  fireEvent.click(await screen.findByRole('menuitem', { name: /^executar$/ }));
  const menu = (await screen.findByRole('menuitem', { name: /^outro comando…/ })).closest<HTMLElement>('[role="menu"]')!;
  expect(within(menu).getByText(where)).toBeInTheDocument();
  expect(within(menu).getAllByRole('menuitem').map((one) => one.textContent)).toEqual(['hive test', 'seed', 'outro comando…Ctrl+Shift+R']);
});

test('with no command only the label and outro comando… are there (#973)', async () => {
  render(panel(onDisk(live)));
  const menu = await openRunMenu();
  expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
  expect(within(menu).queryByRole('separator')).not.toBeInTheDocument();
});

test('a command starts at once, and the keyboard goes back to the terminal (#973)', async () => {
  render(withCommands(panel(onDisk(live))));
  answer('W1');
  const menu = await openRunMenu();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'seed' }));
  await waitFor(() => expect(asks()).toEqual([{ command: 'seed' }]));
  await afterRadix();
  press('x');
  expect(typedInto('W1')).toEqual(['x']);
});

test('outro comando… ends with the picker open and its field focused (#973)', async () => {
  render(withCommands(panel(onDisk(live))));
  const menu = await openRunMenu();
  fireEvent.click(within(menu).getByRole('menuitem', { name: /^outro comando…/ }));
  await afterRadix();
  await waitFor(() => expect(field()).toHaveFocus());
  expect(asks()).toEqual([]);
});

test('outro comando… of a panel that is not the focused one opens that panel\'s picker (#973)', async () => {
  setPanelsInView(['I1', 'I2']);
  render(withCommands(<>{panel(onDisk(live))}{panel(onDisk(liveTask('I2', 'W2', S2)))}</>));
  await openMenu(2);
  act(() => focusPanel('I1')); // opened with the mouse, the ⋯ need not have moved the focus
  fireEvent.click(item(/^executar$/));
  fireEvent.click(await screen.findByRole('menuitem', { name: /^outro comando…/ }));
  await afterRadix();
  await waitFor(() => expect(field()).toHaveFocus());
  expect(screen.getByRole('dialog', { name: 'executar na worktree de #2' })).toBeInTheDocument();
  expect(readMonitorFocus()).toMatchObject({ focused: 'I2', isPicking: true });
});

test('with no worktree ready executar is disabled (#973)', async () => {
  render(withCommands(panel(live)));
  await openMenu();
  expect(item(/^executar$/)).toHaveAttribute('data-disabled');
});
