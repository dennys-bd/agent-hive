import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FileOpenerContext, type OpenFile } from '@/components/terminal-tabs';
import type { TaskActivity } from '@/lib/activities';
import { focusPanel, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView } from '@/lib/monitor-view';
import { readView, resetViewState } from '@/lib/view-state';
import {
  answer, asleepTask, attached, endOf, layOut, liveTask, panel, press, runOf, S1, S2, sessionOf, setUpPanels, sizesOf, taskOf, tearDownPanels, terminalOf, typedInto,
} from './monitor-panel-harness';
import { FakeTerminal } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// What a monitor's panel shows of its activity (#964)
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const NOTE = 'sem saída para mostrar';
const WHY = 'a saída não foi guardada. a conversa volta ao continuar.';
const region = (): HTMLElement => screen.getByRole('region', { name: '#1 Task 1' });

// Two live sessions, S1 in W1 and S2 in W2
function twoSessions() {
  const [one, other] = [runOf('W1'), runOf('W2')];
  return taskOf('I1', { runs: [one, other], sessions: [{ session: sessionOf(S1), run: one, status: 'working' }, { session: sessionOf(S2), run: other, status: 'working' }] });
}

test('a picked chip opens its session\'s socket, closes the other\'s and is kept across a remount from the stored value (#964)', async () => {
  const user = userEvent.setup();
  setPanelsInView(['I1']);
  const { unmount } = render(panel(twoSessions()));
  expect(attached()).toEqual(['W1']);
  await user.click(screen.getByRole('button', { name: /22222222/ }));
  expect(attached()).toEqual(['W2']);
  answer('W2');
  press('x');
  expect(typedInto('W2')).toEqual(['x']); // the pick gives the new terminal the keyboard
  expect(readMonitorView().shown).toEqual({ I1: { ptyId: 'W2', sessionId: S2 } });
  const stored: unknown = JSON.parse(JSON.stringify(readView('monitor')));
  unmount();
  expect(attached()).toEqual([]);
  resetViewState({ monitor: stored });
  render(panel(twoSessions()));
  expect(attached()).toEqual(['W2']);
  expect(screen.getByRole('button', { name: /22222222/ })).toHaveAttribute('aria-pressed', 'true');
});

test('a captured session attaches to its terminal\'s pty (#964)', () => {
  const run = runOf('W1', { terminalId: 'T1' });
  render(panel(taskOf('I1', { runs: [run], sessions: [{ session: sessionOf(S1), run, status: 'working' }], terminals: [terminalOf('T1', { runId: 'W1' })] })));
  expect(attached()).toEqual(['T1']);
});

test('unmounted it posts no size; mounted again it posts its grid once, focused or not (#964)', () => {
  const grid = { type: 'resize', cols: 120, rows: 30, redraw: true };
  for (const inView of [['I1'], ['I2', 'I1']]) {
    setUpPanels();
    setPanelsInView(inView);
    const { unmount } = render(panel(liveTask('I1', 'W1', S1)));
    answer('W1');
    layOut();
    layOut();
    expect(sizesOf('W1')).toEqual([grid]);
    unmount();
    layOut();
    expect(sizesOf('W1')).toEqual([grid]);
    const back = render(panel(liveTask('I1', 'W1', S1)));
    answer('W1');
    layOut();
    expect(sizesOf('W1')).toEqual([grid, grid]);
    back.unmount();
    tearDownPanels();
  }
});

test('asleep with its output kept: the output, dimmed, and no key goes out (#964)', () => {
  setPanelsInView(['I1']);
  render(panel(asleepTask('I1', S1, 'W1')));
  answer('W1');
  endOf('W1');
  expect(document.querySelector('[data-pty-id="W1"]')).toHaveAttribute('data-asleep', 'true');
  expect(FakeTerminal.all[0].options.disableStdin).toBe(true);
  expect(within(region()).getByRole('button', { name: 'continuar' })).toBeInTheDocument(); // #966: in the bar under it, never over its output
  expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  press('x');
  expect(typedInto('W1')).toEqual([]);
});

test('asleep with no output, or with no pty left: the two lines (#964)', () => {
  const { rerender } = render(panel(asleepTask('I1', S1, 'W1')));
  answer('W1', '');
  expect(screen.queryByText(NOTE)).not.toBeInTheDocument(); // still open: it may yet come
  endOf('W1');
  expect(screen.getByText(NOTE)).toBeInTheDocument();
  expect(screen.getByText(WHY)).toBeInTheDocument();
  rerender(panel(asleepTask('I1', S2)));
  expect(attached()).toEqual([]);
  expect(screen.getByText(WHY)).toBeInTheDocument();
});

test('a sleeping terminal with no output has the first line alone, and so has an activity with nothing to show; a wake attaches again (#964)', () => {
  const terminal = (asleep: boolean) => taskOf('I1', { status: 'empty', sleeping: asleep, runs: asleep ? [] : [runOf('T1', { kind: 'terminal' })], terminals: [terminalOf('T1', { asleep })] });
  const { rerender } = render(panel(terminal(true)));
  endOf('T1');
  expect(screen.getByText(NOTE)).toBeInTheDocument();
  expect(screen.queryByText(WHY)).not.toBeInTheDocument();
  rerender(panel(terminal(false))); // it wakes in its own pty id
  expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  expect(attached()).toEqual(['T1']); // a new socket: the note's own terminal closed the first
  rerender(panel(taskOf('I1')));
  expect(screen.getByText(NOTE)).toBeInTheDocument();
  expect(screen.queryByText(WHY)).not.toBeInTheDocument();
});

test('a live run whose socket closes with no output keeps its screen until the state says it sleeps (#964)', () => {
  const { rerender } = render(panel(liveTask('I1', 'W1', S1)));
  endOf('W1');
  expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  rerender(panel(asleepTask('I1', S1, 'W1')));
  expect(screen.getByText(NOTE)).toBeInTheDocument();
});

test.each<[TaskActivity['status'], string]>([
  ['waiting', 'border-waiting'], ['approval', 'border-review'], ['external', 'border-external'], ['backoff', 'border-backoff'], ['working', 'border-border'], ['empty', 'border-border'],
])('a panel that is %s has %s (#964)', (status, border) => {
  render(panel(taskOf('I1', { status })));
  expect(region()).toHaveClass(border);
});

test('only the focused panel has the ring, and its idle cursor is solid (#964)', () => {
  setPanelsInView(['I1', 'I2']);
  render(<>{panel(liveTask('I1', 'W1', S1))}{panel(liveTask('I2', 'W2', S2))}</>);
  const second = screen.getByRole('region', { name: '#2 Task 2' });
  const cursors = (): unknown[] => FakeTerminal.all.map((term) => term.options.cursorInactiveStyle);
  expect([region().classList.contains('ring-2'), second.classList.contains('ring-2'), cursors()]).toEqual([true, false, ['block', 'outline']]);
  layOut();
  answer('W2');
  act(() => focusPanel('I2'));
  expect([region().classList.contains('ring-2'), second.classList.contains('ring-2'), cursors()]).toEqual([false, true, ['outline', 'block']]);
});

test('a task reference\'s click shows the task in the flow, a file\'s opens it through the page\'s opener (#964)', async () => {
  const openFile = vi.fn<OpenFile>(() => true);
  const showTask = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"taskId":"board:I7"}', { status: 200, headers: { 'content-type': 'application/json' } })));
  render(<FileOpenerContext.Provider value={openFile}>{panel(liveTask('I1', 'W1', S1), { fileLinks: true, showTask })}</FileOpenerContext.Provider>);
  const [term] = FakeTerminal.all;
  const [files, refs] = term.providers;
  term.lines = ['edited src/app.ts:12:3'];
  files.provideLinks(1, (links) => links?.[0].activate());
  expect(openFile).toHaveBeenCalledWith('I1', 'src/app.ts', { line: 12, col: 3 });
  term.lines = ['see #7'];
  refs.provideLinks(1, (links) => links?.[0].activate());
  await vi.waitFor(() => expect(showTask).toHaveBeenCalledWith('board:I7'));
});
