import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import type { TaskActivity } from '@/lib/activities';
import { focusPanel, readMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { updateMonitorView, withShown } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';
import { toast } from '@/lib/toast';
import {
  afterRadix, answer, asleepTask, KEYS, liveTask, panel, posts, press, runOf, S1, S2, serve, sessionOf, setUpPanels, taskOf, tearDownPanels, terminalOf, typedInto,
} from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));
vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() }) }));

// The focused panel's keys (#966), pressed where the keyboard is
beforeEach(() => {
  setUpPanels();
  serve();
  setPanelsInView(['I1', 'I2']);
});
afterEach(() => {
  setShortcuts({});
  tearDownPanels();
});

/** true: the page let the key through. */
const hit = (init: KeyboardEventInit, target: Element = document.activeElement ?? document.body): boolean => fireEvent.keyDown(target, init);
const openers = () => ({ openRun: vi.fn(), openActivity: vi.fn() });
function place(name: string, value: string): Element {
  const element = document.body.appendChild(document.createElement('div'));
  element.setAttribute(name, value);
  onTestFinished(() => element.remove());
  return element;
}
const two = (): TaskActivity => {
  const [first, second] = [runOf('W1'), runOf('W2')];
  return taskOf('I1', { runs: [first, second], sessions: [{ session: sessionOf(S1), run: first, status: 'working' }, { session: sessionOf(S2), run: second, status: 'working' }] });
};
const withTerminal = taskOf('I1', { runs: [runOf('T1', { kind: 'terminal' })], terminals: [terminalOf('T1')] });

test.each<[string, TaskActivity, unknown[][], unknown[][]]>([
  ['a live run', liveTask('I1', 'W1', S1), [['I1', 'W1']], []],
  ['a sleeping run', asleepTask('I1', S1, 'W1'), [['I1', 'W1']], []],
  ['a kept session with no run', asleepTask('I1', S1), [], [['I1']]],
])('Ctrl+Shift+Enter opens %s in activities and wakes nothing (#966)', (_name, activity, runs, activities) => {
  const props = openers();
  render(panel(activity, props));
  expect(hit(KEYS.open)).toBe(false);
  expect([props.openRun.mock.calls, props.openActivity.mock.calls]).toEqual([runs, activities]);
  expect(posts()).toEqual([]);
});

test('no key, held or not, reaches the focused terminal, and a held one acts once (#966)', () => {
  const props = openers();
  render(panel(liveTask('I1', 'W1', S1), props));
  answer('W1');
  const heard = vi.fn();
  const field = document.activeElement as HTMLElement;
  expect(field.tagName).toBe('TEXTAREA');
  field.addEventListener('keydown', heard);
  for (const init of [KEYS.expand, KEYS.sleep, KEYS.open]) {
    expect(hit(init, field)).toBe(false);
    expect(hit({ ...init, repeat: true }, field)).toBe(false);
  }
  expect(heard).not.toHaveBeenCalled();
  expect(props.openRun).toHaveBeenCalledOnce();
  expect(posts()).toEqual(['/ptys/W1/stop']);
  expect(readMonitorFocus().isExpanded).toBe(true);
});

test('a held Ctrl+Shift+Enter says nothing to what shows next, until it is released (#966)', () => {
  const { unmount } = render(panel(liveTask('I1', 'W1', S1)));
  hit(KEYS.open);
  unmount(); // the activities view took the monitor's place
  const next = document.body.appendChild(document.createElement('textarea'));
  expect(hit({ ...KEYS.open, repeat: true }, next)).toBe(false);
  fireEvent.keyUp(next, { key: 'Enter', code: 'Enter' });
  expect(hit(KEYS.open, next)).toBe(true);
  next.remove();
});

test('Ctrl+Shift+. sleeps the shown session and no other, with the sleep notice (#966)', async () => {
  updateMonitorView((view) => withShown(view, 'I1', { ptyId: 'W2', sessionId: S2 }));
  render(<>{panel(two())}{panel(liveTask('I2', 'W5', S1))}</>);
  hit(KEYS.sleep);
  expect(posts()).toEqual(['/ptys/W2/stop']);
  await waitFor(() => expect(toast.custom).toHaveBeenCalled());
});

test('a second Ctrl+Shift+. never sleeps the activity\'s next session: with no session picked, the panel stays on the one it slept (#966)', () => {
  const { rerender } = render(panel(two()));
  hit(KEYS.sleep);
  const second = runOf('W2');
  rerender(panel(taskOf('I1', {
    runs: [second], slept: [{ run: runOf('W1'), sessionId: S1 }],
    sessions: [{ session: sessionOf(S1), status: 'empty' }, { session: sessionOf(S2), run: second, status: 'working' }],
  })));
  hit(KEYS.sleep);
  expect(posts()).toEqual(['/ptys/W1/stop']);
  expect(screen.getByRole('button', { name: 'continuar' })).toBeInTheDocument();
});

test('on a terminal with an agent the Hive did not start it asks first; cancelar sleeps nothing and gives the keyboard back (#966)', async () => {
  const user = userEvent.setup();
  serve(undefined, ['claude']);
  render(panel(withTerminal));
  answer('T1');
  hit(KEYS.sleep);
  const dialog = await screen.findByRole('alertdialog', { name: 'Dormir sessão' });
  const cancel = within(dialog).getAllByRole('button', { name: 'cancelar' }).at(-1) as HTMLElement; // the footer's: the header's × has the same name
  expect(hit(KEYS.sleep, cancel)).toBe(true); // a confirm holds the keys
  hit(KEYS.expand, cancel); // the confirm prevents every Enter itself, so only the effect tells
  expect(readMonitorFocus().isExpanded).toBe(false);
  await user.click(cancel);
  await afterRadix();
  expect(posts()).toEqual([]);
  press('x');
  expect(typedInto('T1')).toEqual(['x']);
  hit(KEYS.sleep);
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'dormir' }));
  await waitFor(() => expect(posts()).toEqual(['/ptys/T1/stop']));
});

test('a terminal with no such agent sleeps at once; on a sleeping session the key does nothing and is not typed (#966)', async () => {
  const { rerender } = render(panel(withTerminal));
  hit(KEYS.sleep);
  await waitFor(() => expect(posts()).toEqual(['/ptys/T1/stop']));
  serve();
  rerender(panel(asleepTask('I1', S1, 'W1')));
  expect(hit(KEYS.sleep)).toBe(false);
  expect(posts()).toEqual([]);
});

test('the keys follow the focus to another panel (#966)', () => {
  const props = openers();
  render(<>{panel(liveTask('I1', 'W1', S1), props)}{panel(liveTask('I2', 'W2', S2), props)}</>);
  act(() => focusPanel('I2'));
  hit(KEYS.open);
  expect(props.openRun.mock.calls).toEqual([['I2', 'W2']]);
});

test('in a dialog, a confirm or an open menu, and with Settings open, the keys are the page\'s (#966)', () => {
  const props = openers();
  render(panel(liveTask('I1', 'W1', S1), props));
  for (const role of ['dialog', 'alertdialog', 'menu']) {
    const box = place('role', role);
    for (const init of Object.values(KEYS)) expect(hit(init, box), role).toBe(true);
  }
  place('data-settings-page', '');
  for (const init of Object.values(KEYS)) expect(hit(init)).toBe(true);
  expect([props.openRun.mock.calls, posts(), readMonitorFocus().isExpanded]).toEqual([[], [], false]);
});

test('Ctrl+Alt+Shift+Enter expands the focused panel and goes back, with the keyboard in its terminal both ways (#966)', () => {
  render(panel(liveTask('I1', 'W1', S1)));
  answer('W1');
  for (const isExpanded of [true, false]) {
    (document.activeElement as HTMLElement).blur();
    hit(KEYS.expand);
    expect(readMonitorFocus()).toMatchObject({ focused: 'I1', isExpanded });
    press('x');
  }
  expect(typedInto('W1')).toEqual(['x', 'x']);
});

test('rebound and turned off, they follow the saved config (#966)', () => {
  const props = openers();
  setShortcuts({ monitorOpen: 'CmdOrCtrl+Alt+Shift+O', monitorSleep: null });
  render(panel(liveTask('I1', 'W1', S1), props));
  expect([hit(KEYS.open), hit(KEYS.sleep)]).toEqual([true, true]);
  hit({ key: 'O', code: 'KeyO', ctrlKey: true, altKey: true, shiftKey: true });
  expect(props.openRun).toHaveBeenCalledOnce();
  expect(posts()).toEqual([]);
});
