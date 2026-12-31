import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CommandRun } from '../../src/command-runs';
import { ConsoleContext, type OpenConsole } from '@/hooks/use-console';
import type { TaskActivity } from '@/lib/activities';
import { setPanelsInView } from '@/lib/monitor-focus';
import { afterRadix, answer, commandRun, liveTask, panel, posts, press, S1, serve, setUpPanels, settle, tearDownPanels, typedInto } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));
vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }) }));

// A panel's command chips (#973), 65 seconds after the fixture's start
const START = Date.parse('2026-12-31T10:00:00.000Z');
const at = (seconds: number): string => new Date(START + seconds * 1000).toISOString();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: START + 65_000 });
  setUpPanels();
  serve();
  setPanelsInView(['I1']);
});
afterEach(() => {
  vi.useRealTimers();
  tearDownPanels();
});

const live = liveTask('I1', 'W1', S1);
const activity: TaskActivity = { ...live, activity: { ...live.activity, worktree: '/wt' } };
const seed = commandRun({ name: 'seed', ptyId: 'R2', channelId: 'command:hive:seed', startedAt: at(57) });
const sleep: CommandRun = commandRun({ name: undefined, line: 'sleep 2', ptyId: 'R3', channelId: 'line:hive', state: 'done', startedAt: at(60), endedAt: at(62), exitCode: 0 } as Partial<CommandRun>);
const broken: CommandRun = { ...sleep, line: 'exit 3', state: 'failed', exitCode: 3 } as CommandRun;
const withRuns = (...runs: CommandRun[]) => panel(activity, { commandRuns: { runs, seen: new Set() } });
const chips = (): (string | null)[] => [...document.querySelectorAll('[data-command-chip] > *')].map((chip) => chip.textContent);
const underConsole = (openConsole: OpenConsole, children: ReactNode) => <ConsoleContext.Provider value={openConsole}>{children}</ConsoleContext.Provider>;

test('with nothing to say there is no chip (#973)', () => {
  render(withRuns());
  expect(document.querySelector('[data-command-chip]')).toBeNull();
});

test.each<[string, CommandRun[], string[]]>([
  ['one running', [commandRun()], ['hive test · 1:05']],
  ['two running', [commandRun(), seed], ['2 comandos · 1:05']],
  ['a done one', [sleep], ['sleep 2 · 0:02']],
  ['a failed one', [broken], ['exit 3 · falhou · exit 3']],
  ['a failure beside what runs', [commandRun(), broken], ['hive test · 1:05', 'exit 3 · falhou · exit 3']],
])('%s (#973)', (_name, runs, texts) => {
  render(withRuns(...runs));
  expect(chips()).toEqual(texts);
});

test('only a running one turns and can be cancelled; done has its check, a failure its border (#973)', () => {
  const { rerender } = render(withRuns(commandRun()));
  expect(screen.getByTestId('spinner')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'cancelar hive test' })).toBeInTheDocument();
  rerender(withRuns(sleep));
  expect(document.querySelector('[data-command-chip] svg')).toHaveClass('text-working');
  rerender(withRuns(broken));
  expect(document.querySelector('[data-command-chip] > *')).toHaveClass('border-destructive');
  expect(screen.queryByTestId('spinner')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^cancelar/ })).not.toBeInTheDocument();
});

test('a chip opens the console on its run, its whole name in the tooltip (#973)', () => {
  const openConsole = vi.fn();
  const { rerender } = render(underConsole(openConsole, withRuns(commandRun())));
  fireEvent.click(screen.getByTitle('hive test'));
  rerender(underConsole(openConsole, withRuns(sleep)));
  fireEvent.click(screen.getByTitle('sleep 2'));
  rerender(underConsole(openConsole, withRuns(broken)));
  fireEvent.click(screen.getByTitle('exit 3'));
  expect(openConsole.mock.calls).toEqual([['command:hive:hive test', 'R1', true], ['line:hive', 'R3', true], ['line:hive', 'R3', true]]);
});

test('× stops the run at once, a single time, and gives the keyboard to the terminal (#973)', async () => {
  render(withRuns(commandRun()));
  answer('W1');
  const cancel = screen.getByRole('button', { name: 'cancelar hive test' });
  fireEvent.click(cancel);
  expect(cancel).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(cancel);
  await settle();
  expect(posts()).toEqual(['/ptys/R1/stop']);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(cancel).toHaveAttribute('aria-disabled', 'true'); // until the run is gone
  press('x');
  expect(typedInto('W1')).toEqual(['x']);
});

test('a refused stop can be asked again (#973)', async () => {
  serve(() => ({ status: 500, body: { error: 'x' } }));
  render(withRuns(commandRun()));
  const cancel = screen.getByRole('button', { name: 'cancelar hive test' });
  fireEvent.click(cancel);
  await waitFor(() => expect(cancel).not.toHaveAttribute('aria-disabled'));
  fireEvent.click(cancel);
  await settle();
  expect(posts()).toEqual(['/ptys/R1/stop', '/ptys/R1/stop']);
});

const openMany = async (): Promise<HTMLElement> => {
  await userEvent.setup().click(screen.getByRole('button', { name: '2 comandos · 1:05' }));
  return screen.findByRole('dialog', { name: 'na worktree de #1' });
};

test('the popover of several has a row for each, with its own time, cancel and channel (#973)', async () => {
  const openConsole = vi.fn();
  render(underConsole(openConsole, withRuns(commandRun(), seed)));
  const [first, second] = within(await openMany()).getAllByRole('listitem');
  expect([first, second].map((row) => row.textContent)).toEqual(['hive test1:05cancelar', 'seed0:08cancelar']);
  fireEvent.click(within(first).getByRole('button', { name: 'cancelar hive test' }));
  await settle();
  expect(posts()).toEqual(['/ptys/R1/stop']);
  fireEvent.click(within(second).getByRole('button', { name: 'ver no console' }));
  expect(openConsole.mock.calls).toEqual([['command:hive:seed', 'R2', true]]);
  await afterRadix();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('executar outro… opens the picker once the popover has closed (#973)', async () => {
  render(withRuns(commandRun(), seed));
  fireEvent.click(within(await openMany()).getByRole('button', { name: /^executar outro…/ }));
  await afterRadix();
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'comando' })).toHaveFocus());
  expect(screen.queryByRole('dialog', { name: 'na worktree de #1' })).not.toBeInTheDocument();
});

test('a row that leaves with the keyboard hands it to the popover while others still run (#973)', async () => {
  const third = commandRun({ name: 'build', ptyId: 'R4', channelId: 'command:hive:build', startedAt: at(60) });
  const { rerender } = render(withRuns(commandRun(), seed, third));
  await userEvent.setup().click(screen.getByRole('button', { name: '3 comandos · 1:05' }));
  const popover = await screen.findByRole('dialog', { name: 'na worktree de #1' });
  act(() => within(popover).getByRole('button', { name: 'cancelar seed' }).focus());
  rerender(withRuns(commandRun(), third));
  expect(popover).toContainElement(document.activeElement as HTMLElement);
});

test('the popover closes when one is left, and the keyboard it held goes to the terminal (#973)', async () => {
  const { rerender } = render(withRuns(commandRun(), seed));
  answer('W1');
  expect(await openMany()).toContainElement(document.activeElement as HTMLElement);
  rerender(withRuns(seed));
  await afterRadix();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(chips()).toEqual(['seed · 0:08']);
  press('x');
  expect(typedInto('W1')).toEqual(['x']);
});

test('the time moves and a done chip leaves by itself, and the panel around is not drawn again (#973)', async () => {
  const bar = vi.fn((_activity: TaskActivity, otherwise: ReactNode) => otherwise); // MonitorPanel calls it once a draw
  const { rerender } = render(panel(activity, { commandRuns: { runs: [commandRun()], seen: new Set() }, approvalBar: bar }));
  await settle();
  const drawn = bar.mock.calls.length;
  act(() => { vi.advanceTimersByTime(3000); });
  expect(chips()).toEqual(['hive test · 1:08']);
  expect(bar).toHaveBeenCalledTimes(drawn);
  rerender(withRuns(sleep)); // ended at 62 s; now is 68 s
  expect(chips()).toEqual(['sleep 2 · 0:02']);
  act(() => { vi.advanceTimersByTime(4000); });
  expect(chips()).toEqual([]);
});
