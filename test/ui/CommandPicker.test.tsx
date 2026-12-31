import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TaskActivity } from '@/lib/activities';
import { openPicker, readMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { toast } from '@/lib/toast';
import { WorkspaceCommandsContext } from '@/lib/workspace-commands';
import { afterRadix, answer, asks, grid, liveTask, localOf, measure, panel, pin, press, S1, S2, serve, setUpPanels, tearDownPanels, typedInto } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));
vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }) }));

// The panel's command picker (#973)
const COMMANDS = { hive: ['hive test', 'seed', 'build'] };
const LINES = '/command-lines?workspace=hive';
const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const taken = () => ({ body: { ok: true, ptyId: 'R9' } });

beforeEach(() => {
  setUpPanels();
  vi.mocked(toast).mockClear();
  serve(taken, [], { [LINES]: [{ line: 'pnpm vitest run rules', lastRunAt: minutesAgo(6) }, { line: 'pnpm lint', lastRunAt: minutesAgo(20) }, { line: 7 }] });
  setPanelsInView(['I1', 'I2']);
});
afterEach(tearDownPanels);

const onDisk = (activity: TaskActivity): TaskActivity => ({ ...activity, activity: { ...activity.activity, worktree: '/wt' } });
const first = onDisk(liveTask('I1', 'W1', S1));
const second = onDisk(liveTask('I2', 'W2', S2));
const page = (children: ReactNode) => <WorkspaceCommandsContext.Provider value={COMMANDS}>{children}</WorkspaceCommandsContext.Provider>;
const fieldNow = (): HTMLElement | null => screen.queryByRole('combobox', { name: 'comando' });
const names = (): (string | null)[] => screen.queryAllByRole('option').map((row) => row.textContent);
async function openIt(): Promise<HTMLElement> {
  act(() => openPicker('I1'));
  await screen.findByRole('option', { name: /^pnpm lint/ }); // the recents are read
  return screen.getByRole('combobox', { name: 'comando' });
}

test('from the top: where it runs, the field with the keyboard, the commands, the recents with their time, the hints (#973)', async () => {
  render(page(panel(first)));
  answer('W1');
  const field = await openIt();
  expect(field).toHaveFocus();
  const picker = within(screen.getByRole('dialog', { name: 'executar na worktree de #1' }));
  expect(within(picker.getByRole('group', { name: 'comandos do workspace' })).getAllByRole('option').map((row) => row.textContent)).toEqual(['hive test', 'seed', 'build']);
  expect(within(picker.getByRole('group', { name: 'recentes' })).getAllByRole('option').map((row) => row.textContent)).toEqual(['pnpm vitest run ruleshá 6 min', 'pnpm linthá 20 min']);
  expect(picker.getByText('↵ executa · a saída vai para o console')).toBeInTheDocument();
  expect(picker.getByText('esc fecha')).toBeInTheDocument();
  expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument();
});

test('on a local activity it says the checkout, and needs no worktree (#973)', async () => {
  setPanelsInView(['local/hive']);
  render(page(panel(localOf())));
  act(() => openPicker('local/hive'));
  expect(await screen.findByRole('dialog', { name: 'executar no checkout de hive' })).toBeInTheDocument();
});

test('with no recent line, or a read that failed, the group is absent (#973)', async () => {
  serve(taken);
  const { unmount } = render(page(panel(first)));
  act(() => openPicker('I1'));
  await afterRadix();
  expect(screen.queryByRole('group', { name: 'recentes' })).not.toBeInTheDocument();
  unmount();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"x"}', { status: 500, headers: { 'content-type': 'application/json' } })));
  render(page(panel(first)));
  await afterRadix();
  expect(fieldNow()).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'recentes' })).not.toBeInTheDocument();
});

test('the text filters both groups, whatever its case, and an empty group is not drawn (#973)', async () => {
  const user = userEvent.setup();
  render(page(panel(first)));
  await openIt();
  await user.keyboard('TEST');
  expect(names()).toEqual(['hive test', 'pnpm vitest run ruleshá 6 min']);
  await user.clear(fieldNow()!);
  await user.keyboard('lint');
  expect(names()).toEqual(['pnpm linthá 20 min']);
  expect(screen.queryByRole('group', { name: 'comandos do workspace' })).not.toBeInTheDocument();
});

test.each<[string, string, { command?: string; line?: string }[]]>([
  ['nothing', '', []],
  ['a blank', '   ', []],
  ['a command\'s name', 'seed', [{ command: 'seed' }]],
  ['a part of one', 'hive te', [{ line: 'hive te' }]],
  ['a line', 'pnpm lint', [{ line: 'pnpm lint' }]],
])('↵ on %s (#973)', async (_name, text, expected) => {
  const user = userEvent.setup();
  render(page(panel(first)));
  await openIt();
  await user.keyboard(`${text}{Enter}`);
  await afterRadix();
  expect(asks()).toEqual(expected);
  expect(readMonitorFocus().isPicking).toBe(expected.length === 0);
});

test('↓ and ↑ highlight a row, which ↵ runs; past an end they go around (#973)', async () => {
  const user = userEvent.setup();
  render(page(panel(first)));
  const field = await openIt();
  const selected = (): string | null => screen.getByRole('option', { selected: true }).textContent;
  await user.keyboard('{ArrowUp}');
  expect(selected()).toBe('pnpm linthá 20 min');
  await user.keyboard('{ArrowDown}');
  expect(selected()).toBe('hive test');
  await user.keyboard('{ArrowDown}');
  expect(selected()).toBe('seed');
  expect(field).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { selected: true }).id);
  await user.keyboard('{Enter}');
  await waitFor(() => expect(asks()).toEqual([{ command: 'seed' }]));
});

test('typing clears the highlight, and a resting pointer changes nothing of what ↵ runs (#973)', async () => {
  const user = userEvent.setup();
  render(page(panel(first)));
  await openIt();
  await user.keyboard('{ArrowDown}e');
  expect(screen.queryByRole('option', { selected: true })).not.toBeInTheDocument();
  await user.hover(screen.getByRole('option', { name: 'seed' }));
  await user.keyboard('{Enter}');
  await waitFor(() => expect(asks()).toEqual([{ line: 'e' }]));
});

test('a click runs a command by its name and a recent as a line, also one that reads as a command (#973)', async () => {
  const user = userEvent.setup();
  serve(taken, [], { [LINES]: [{ line: 'pnpm lint', lastRunAt: minutesAgo(1) }, { line: 'seed', lastRunAt: minutesAgo(2) }] });
  render(page(panel(first)));
  await openIt();
  await user.click(within(screen.getByRole('group', { name: 'comandos do workspace' })).getByRole('option', { name: 'seed' }));
  await waitFor(() => expect(asks()).toEqual([{ command: 'seed' }]));
  await afterRadix();
  await openIt();
  await user.click(within(screen.getByRole('group', { name: 'recentes' })).getByRole('option', { name: /^seed/ }));
  await waitFor(() => expect(asks()).toEqual([{ command: 'seed' }, { line: 'seed' }]));
});

test('a composition\'s ↵, a held one and one with a modifier post nothing; a double ↵ posts once (#973)', async () => {
  render(page(panel(first)));
  const field = await openIt();
  fireEvent.change(field, { target: { value: 'pwd' } });
  for (const init of [{ isComposing: true }, { repeat: true }, { ctrlKey: true, shiftKey: true }]) fireEvent.keyDown(field, { key: 'Enter', ...init });
  expect(asks()).toEqual([]);
  fireEvent.keyDown(field, { key: 'Enter' });
  fireEvent.keyDown(field, { key: 'Enter' });
  await afterRadix();
  expect(asks()).toEqual([{ line: 'pwd' }]);
});

test('a refusal keeps it open with its text, and the next ↵ asks again (#973)', async () => {
  const user = userEvent.setup();
  serve(() => ({ status: 409, body: { error: 'ocupada' } }), [], { [LINES]: [{ line: 'pnpm lint', lastRunAt: minutesAgo(1) }] });
  render(page(panel(first)));
  const field = await openIt();
  await user.keyboard('pwd{Enter}');
  await waitFor(() => expect(asks()).toHaveLength(1));
  await afterRadix();
  expect(field).toHaveValue('pwd');
  expect(field).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(asks()).toHaveLength(2));
});

test.each([['esc', '{Escape}'], ['an accepted run', 'pwd{Enter}']])('%s closes it and gives the keyboard to the terminal (#973)', async (_name, keys) => {
  const user = userEvent.setup();
  render(page(panel(first)));
  answer('W1');
  await openIt();
  await user.keyboard(keys);
  await waitFor(() => expect(fieldNow()).not.toBeInTheDocument());
  await afterRadix();
  press('x');
  expect(typedInto('W1')).toEqual(['x']);
});

test('a click on another panel\'s terminal closes it and leaves the keyboard there, whatever a late answer says (#973)', async () => {
  const user = userEvent.setup();
  let release = (): void => undefined;
  render(page(<>{panel(first)}{panel(second)}</>));
  answer('W1');
  answer('W2');
  await openIt();
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => {
    release = () => resolve(new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
  })));
  await user.keyboard('pwd{Enter}');
  const terminal = screen.getByRole('region', { name: '#2 Task 2' }).querySelector('textarea')!;
  await user.click(terminal);
  await afterRadix();
  expect(fieldNow()).not.toBeInTheDocument();
  release();
  await afterRadix();
  expect(terminal).toHaveFocus();
  expect(readMonitorFocus()).toMatchObject({ focused: 'I2', isPicking: false });
});

test('leaving the monitor closes it: it does not reopen on the way back (#973)', async () => {
  pin('I1');
  const { rerender } = render(page(grid([first])));
  measure();
  act(() => openPicker('I1'));
  expect(fieldNow()).toBeInTheDocument();
  rerender(page(grid([first], { isShown: false })));
  expect(readMonitorFocus().isPicking).toBe(false);
  rerender(page(grid([first])));
  measure();
  expect(fieldNow()).not.toBeInTheDocument();
});

test('with no worktree ready it does not open: a toast says why (#973)', () => {
  render(page(panel(liveTask('I1', 'W1', S1))));
  act(() => openPicker('I1'));
  expect(fieldNow()).not.toBeInTheDocument();
  expect(vi.mocked(toast).mock.calls).toEqual([['esta atividade não tem uma worktree pronta para executar']]);
  expect(readMonitorFocus().isPicking).toBe(false);
});

test('panels that mount with the picker already open leave the keyboard to its field (#973)', async () => {
  pin('I1');
  act(() => openPicker('I1'));
  render(page(grid([first])));
  measure();
  await afterRadix();
  expect(fieldNow()).toHaveFocus();
});
