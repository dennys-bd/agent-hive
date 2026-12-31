import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Activity as LiveActivity, State } from '../../src/types';
import { ApprovalBar } from '@/components/monitor/PanelBars';
import { DiffOpenerContext } from '@/components/terminal-tabs';
import type { Activity } from '@/lib/activities';
import { setPanelsInView } from '@/lib/monitor-focus';
import { AWAITED, type Awaiting, awaitingState, runOf as mergeRun } from './approval-state';
import { afterRadix, asleepTask, liveTask, localOf, panel, posts, S1, serve, setUpPanels, taskOf, tearDownPanels } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// The bar of a panel whose task waits for the user's approval (#966)
beforeEach(() => {
  setUpPanels();
  serve();
  setPanelsInView(['I1']);
});
afterEach(tearDownPanels);

const PLAIN: Awaiting = { onApprove: [] };
const WAITING = taskOf('I1', { task: AWAITED, status: 'approval' });
const having = (state: State, work: Partial<LiveActivity>): State => ({ ...state, activities: state.activities.map((activity) => ({ ...activity, ...work })) });
const show = (state: State, activity: Activity = WAITING) =>
  panel(activity, { approvalBar: (one, otherwise) => <ApprovalBar activity={one} state={state} otherwise={otherwise} /> });
const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const FEEDBACK = 'enviar feedback…';

test('aprovar posts what the status box\'s button posts (#966)', async () => {
  const user = userEvent.setup();
  render(show(awaitingState(PLAIN)));
  await user.click(button('aprovar'));
  await waitFor(() => expect(posts()).toEqual(['/activities/a-I1/approve']));
});

test.each<[Awaiting, string, boolean]>([
  [PLAIN, 'aprovar', true], [{}, 'aprovar e mergear', true], [{ merge: mergeRun('running', {}) }, 'mergeando…', false],
])('it says what approving does, and takes feedback unless it is merging: %j (#966)', (setup, label, takesFeedback) => {
  render(show(awaitingState(setup)));
  expect(button(label)).toBeInTheDocument();
  expect(button(FEEDBACK).hasAttribute('disabled')).toBe(!takesFeedback);
});

test('the feedback dialog posts to the activity, na ordem kept, and gives the keyboard back to the panel (#966)', async () => {
  const user = userEvent.setup();
  render(show(awaitingState(PLAIN)));
  await user.click(button(FEEDBACK));
  const dialog = within(await screen.findByRole('dialog', { name: FEEDBACK }));
  await user.type(dialog.getByLabelText('Feedback'), 'split it');
  await user.click(dialog.getByRole('button', { name: 'na ordem' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(vi.mocked(fetch)).toHaveBeenCalledWith('/activities/a-I1/feedback', expect.objectContaining({ body: JSON.stringify({ text: 'split it', start: false }) }));
  await afterRadix();
  expect(screen.getByRole('region', { name: '#1 Task 1' })).toContainElement(document.activeElement as HTMLElement);
});

test('the dialog goes with its approval and does not come back with the next one (#966)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(show(awaitingState(PLAIN)));
  await user.click(button(FEEDBACK));
  expect(await screen.findByRole('dialog', { name: FEEDBACK })).toBeInTheDocument();
  rerender(show(awaitingState({ ...PLAIN, approval: { since: '2026-12-20T10:00:00.000Z' } }))); // approved elsewhere, and the next stage waits already
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(button('aprovar')).toBeInTheDocument();
  rerender(show(having(awaitingState(PLAIN), { approval: undefined })));
  expect(screen.queryByRole('button', { name: 'aprovar' })).not.toBeInTheDocument();
});

test.each<[string, Partial<LiveActivity>, string | undefined]>([
  ['the stage\'s, while its start is recorded', { worktree: '/wt', stageStart: { stage: 'split', commit: 'abc' } }, 'stage'],
  ['the worktree\'s with no start', { worktree: '/wt' }, 'worktree'],
  ['none with no worktree', {}, undefined],
])('ver diff opens %s (#966)', async (_name, work, scope) => {
  const user = userEvent.setup();
  const openDiff = vi.fn();
  render(<DiffOpenerContext.Provider value={openDiff}>{show(having(awaitingState(PLAIN), work))}</DiffOpenerContext.Provider>);
  if (scope === undefined) {
    expect(screen.queryByRole('button', { name: 'ver diff' })).not.toBeInTheDocument();
    return;
  }
  expect(button('ver diff')).toHaveAttribute('title', 'abre o diff em atividades');
  await user.click(button('ver diff'));
  expect(openDiff).toHaveBeenCalledExactlyOnceWith(AWAITED, scope);
});

test('one bar: the approval\'s over a sleeping session; the sleeping one with no approval, and on a local activity whatever the page passes (#966)', () => {
  const asleep = { ...asleepTask('I1', S1, 'W1'), task: AWAITED };
  const { rerender } = render(show(awaitingState(PLAIN), asleep));
  const bars = (): boolean[] => ['aprovar', 'continuar'].map((name) => screen.queryByRole('button', { name }) !== null);
  expect(bars()).toEqual([true, false]);
  const answered = having(awaitingState(PLAIN), { approval: undefined });
  rerender(show(answered, asleep));
  expect(bars()).toEqual([false, true]);
  rerender(show(answered, liveTask('I1', 'W1', S1)));
  expect(bars()).toEqual([false, false]);
  rerender(show(awaitingState(PLAIN), localOf()));
  expect(bars()).toEqual([false, false]);
});
