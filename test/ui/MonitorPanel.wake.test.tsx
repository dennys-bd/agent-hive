import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import type { TaskActivity } from '@/lib/activities';
import { focusPanel, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView, updateMonitorView, withShown } from '@/lib/monitor-view';
import { toast } from '@/lib/toast';
import {
  answer, asleepTask, attached, liveTask, panel, posts, press, runOf, S1, S2, serve, sessionOf, setUpPanels, taskOf, tearDownPanels, terminalOf, typedInto,
} from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));
vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }) }));

// continuar in a sleeping panel's bar (#966): the only thing in the panel that wakes it
beforeEach(() => {
  setUpPanels();
  serve(() => ({ body: { ok: true, ptyId: 'W9' } }));
  setPanelsInView(['I1', 'I2']);
});
afterEach(tearDownPanels);

const spies = () => ({ openRun: vi.fn(), openActivity: vi.fn(), ops: { holdRun: vi.fn(), replaceRun: vi.fn(), releaseRun: vi.fn() } });
const resume = (): HTMLElement => screen.getByRole('button', { name: 'continuar' });
const OPEN_S1 = `/activities/a-I1/sessions/${S1}/open`;

test('a session with its run: it continues in place, a second press sends nothing, and the new terminal takes the keyboard (#966)', async () => {
  const user = userEvent.setup();
  const props = spies();
  const { rerender } = render(panel(asleepTask('I1', S1, 'W1'), props));
  await user.click(resume());
  await waitFor(() => expect(props.ops.replaceRun).toHaveBeenCalledExactlyOnceWith('W1', 'W9'));
  expect(props.ops.holdRun).toHaveBeenCalledExactlyOnceWith('W1');
  expect(resume()).toHaveAttribute('aria-disabled', 'true'); // until the broadcast shows W9 live
  await user.click(resume());
  expect(posts()).toEqual([OPEN_S1]);
  expect(readMonitorView().shown.I1).toEqual({ ptyId: 'W9', sessionId: S1 });
  rerender(panel(liveTask('I1', 'W9', S1), props));
  answer('W9');
  press('a');
  expect(typedInto('W9')).toEqual(['a']);
  expect(screen.queryByRole('button', { name: 'continuar' })).not.toBeInTheDocument();
  expect([props.openRun.mock.calls, props.openActivity.mock.calls]).toEqual([[], []]); // the view never moves
});

const terminal = (asleep: boolean): TaskActivity =>
  taskOf('I1', { runs: asleep ? [] : [runOf('T1', { kind: 'terminal' })], slept: asleep ? [{ run: runOf('T1', { kind: 'terminal' }) }] : [], terminals: [terminalOf('T1', { asleep })] });
const fresh = runOf('W9', { agent: 'codex' });

test.each<[string, TaskActivity, string, string, TaskActivity]>([
  ['a kept session with no run', asleepTask('I1', S1), OPEN_S1, 'W9', liveTask('I1', 'W9', S1)],
  ['a terminal, in its own id', terminal(true), '/terminals/T1/wake', 'T1', terminal(false)],
  ['a session slept before its first prompt', taskOf('I1', { slept: [{ run: runOf('W1', { agent: 'codex' }) }] }), '/activities/a-I1/open', 'W9',
    taskOf('I1', { runs: [fresh], sessions: [{ run: fresh, status: 'working' }] })],
])('%s wakes through the route its sidebar line calls, and takes the keyboard (#966)', async (_name, asleep, route, ptyId, awake) => {
  const user = userEvent.setup();
  serve((url) => ({ body: { ok: true, ptyId: url.startsWith('/terminals/') ? 'T1' : 'W9' } }));
  const { rerender } = render(panel(asleep));
  await user.click(resume());
  await waitFor(() => expect(readMonitorView().shown.I1?.ptyId).toBe(ptyId));
  expect(posts()).toEqual([route]);
  rerender(panel(awake));
  answer(ptyId);
  press('a');
  expect(typedInto(ptyId)).toEqual(['a']);
});

test('another session of the activity that goes live meanwhile does not take the panel (#966)', async () => {
  const user = userEvent.setup();
  const other = runOf('W2');
  const both = (runs: TaskActivity['runs']): TaskActivity => taskOf('I1', {
    runs: [other, ...runs], slept: runs.length === 0 ? [{ run: runOf('W1'), sessionId: S1 }] : [],
    sessions: [{ session: sessionOf(S1), ...(runs[0] === undefined ? {} : { run: runs[0] }), status: 'empty' }, { session: sessionOf(S2), run: other, status: 'working' }],
  });
  const { rerender } = render(panel(asleepTask('I1', S1, 'W1')));
  await user.click(resume());
  rerender(panel(both([])));
  expect(attached()).not.toContain('W2');
  rerender(panel(both([runOf('W9')])));
  expect(attached()).toEqual(['W9']);
});

test('a refused continue shows why, gives the tab back and leaves the bar usable (#966)', async () => {
  const user = userEvent.setup();
  const props = spies();
  serve(() => ({ status: 409, body: { error: 'sem vaga' } }));
  render(panel(asleepTask('I1', S1, 'W1'), props));
  await user.click(resume());
  await waitFor(() => expect(props.ops.releaseRun).toHaveBeenCalledWith('W1'));
  expect(toast.error).toHaveBeenCalled();
  expect(resume()).not.toHaveAttribute('aria-disabled');
  await user.click(resume());
  expect(posts()).toEqual([OPEN_S1, OPEN_S1]);
});

test.each<[string, TaskActivity, TaskActivity]>([
  ['shows asleep', asleepTask('I1', S1, 'W1'), asleepTask('I1', S1, 'W9')],
  ['left no trace', asleepTask('I1', S1, 'W1'), asleepTask('I1', S1, 'W1')],
  ['is a terminal, asleep again in its own id', terminal(true), terminal(true)],
])('a woken run that ended before it was seen live leaves the bar usable after a while: it %s (#966)', async (_name, asleep, after) => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  serve((url) => ({ body: { ok: true, ptyId: url.startsWith('/terminals/') ? 'T1' : 'W9' } }));
  const { rerender } = render(panel(asleep));
  fireEvent.click(resume());
  await act(() => vi.advanceTimersByTimeAsync(100));
  rerender(panel(after));
  expect(resume()).toHaveAttribute('aria-disabled', 'true');
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(resume()).not.toHaveAttribute('aria-disabled');
  fireEvent.click(resume());
  expect(posts()).toHaveLength(2);
});

test('a session picked while the answer is on its way keeps the panel and the keyboard (#966)', async () => {
  const other = runOf('W2');
  const both = (woken?: TaskActivity['runs'][number]): TaskActivity => taskOf('I1', {
    runs: [other, ...(woken === undefined ? [] : [woken])], slept: woken === undefined ? [{ run: runOf('W1'), sessionId: S1 }] : [],
    sessions: [{ session: sessionOf(S1), ...(woken === undefined ? {} : { run: woken }), status: 'empty' }, { session: sessionOf(S2), run: other, status: 'working' }],
  });
  const props = spies();
  updateMonitorView((view) => withShown(view, 'I1', { ptyId: 'W1', sessionId: S1 }));
  const { rerender } = render(panel(both(), props));
  fireEvent.click(resume());
  act(() => { // what a click on its chip does
    updateMonitorView((view) => withShown(view, 'I1', { ptyId: 'W2', sessionId: S2 }));
    focusPanel('I1');
  });
  answer('W2');
  press('a');
  await waitFor(() => expect(props.ops.replaceRun).toHaveBeenCalledWith('W1', 'W9'));
  rerender(panel(both(runOf('W9')), props));
  press('b');
  expect(typedInto('W2')).toEqual(['a', 'b']);
  expect(attached()).not.toContain('W9');
});

test('the woken terminal leaves the keyboard alone once the user moved to another panel (#966)', async () => {
  const user = userEvent.setup();
  const second = liveTask('I2', 'W2', S2);
  const { rerender } = render(<>{panel(asleepTask('I1', S1, 'W1'))}{panel(second)}</>);
  answer('W2');
  await user.click(resume());
  await waitFor(() => expect(readMonitorView().shown.I1?.ptyId).toBe('W9'));
  act(() => focusPanel('I2'));
  rerender(<>{panel(liveTask('I1', 'W9', S1))}{panel(second)}</>);
  answer('W9');
  press('a');
  expect([typedInto('W2'), typedInto('W9')]).toEqual([['a'], []]);
});

test('a click on a sleeping panel, on its bar\'s text, and its focus key wake nothing (#966)', async () => {
  const user = userEvent.setup();
  render(panel(asleepTask('I1', S1, 'W1')));
  await user.click(screen.getByRole('region', { name: '#1 Task 1' }));
  await user.click(screen.getByText(/^dormindo há/));
  act(() => focusPanel('I1'));
  expect(posts()).toEqual([]);
});
