import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Activity } from '@/lib/activities';
import { focusPanel, setPanelsInView, takeKeys } from '@/lib/monitor-focus';
import { answer, asleepTask, attached, fakeBridge, liveTask, panel, press, runOf, S1, S2, sessionOf, settle, setUpPanels, taskOf, tearDownPanels, typedInto } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// Who has the keyboard in the monitor (#964): only the panel the user asked for
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const A = liveTask('I1', 'W1', S1);
const B = liveTask('I2', 'W2', S2);
const ask = (key: string): void => act(() => focusPanel(key));
const regionOf = (n: number): HTMLElement => screen.getByRole('region', { name: `#${n} Task ${n}` });

test('the focused panel\'s keys go out on its session\'s socket, and follow the focus to another panel (#964)', () => {
  setPanelsInView(['I1', 'I2']);
  render(<>{panel(A)}{panel(B)}</>);
  answer('W1');
  answer('W2');
  press('a');
  ask('I2');
  press('b');
  expect([typedInto('W1'), typedInto('W2')]).toEqual([['a'], ['b']]);
});

test.each<[string, Activity]>([['asleep', asleepTask('I2', S2, 'W2')], ['a note', asleepTask('I2', S2)]])(
  'after the focus moves to a panel that is %s, no pty gets the keys (#964)', (_name, second) => {
    setPanelsInView(['I1', 'I2']);
    render(<>{panel(A)}{panel(second)}</>);
    answer('W1');
    ask('I2');
    press('x');
    expect([typedInto('W1'), typedInto('W2')]).toEqual([[], []]);
    expect(regionOf(2)).toContainElement(document.activeElement as HTMLElement);
  },
);

test('asked for again, the focused panel takes the keyboard back from elsewhere (#964)', () => {
  setPanelsInView(['I1']);
  render(<><input aria-label="busca" />{panel(A)}</>);
  answer('W1');
  act(() => screen.getByRole('textbox', { name: 'busca' }).focus());
  press('x');
  ask('I1');
  press('y');
  expect(typedInto('W1')).toEqual(['y']);
});

test('a panel focused because another left the view does not take the keyboard (#964)', () => {
  setPanelsInView(['I1', 'I2']);
  const { rerender } = render(<>{panel(A)}{panel(B)}</>);
  answer('W2');
  act(() => setPanelsInView(['I2']));
  rerender(<>{panel(B)}</>);
  press('x');
  expect(regionOf(2)).toHaveClass('ring-2');
  expect(typedInto('W2')).toEqual([]);
});

test('a new stage run that becomes the shown session by itself does not take the keyboard (#964)', () => {
  setPanelsInView(['I1']);
  const { rerender } = render(panel(A));
  answer('W1');
  press('a');
  const stage = runOf('W9', { kind: 'stage' });
  const next = taskOf('I1', { runs: [stage], sessions: [{ session: sessionOf(S1), status: 'empty' }, { session: sessionOf(S2), run: stage, status: 'working' }] });
  rerender(panel(next));
  answer('W9');
  press('b');
  expect([typedInto('W1'), typedInto('W9')]).toEqual([['a'], []]);
});

test('mounting focused with the DOM focus on nothing it takes the keyboard once the detached tabs are known; with the DOM focus elsewhere it does not (#964)', async () => {
  fakeBridge();
  setPanelsInView(['I1']);
  const { unmount } = render(panel(A));
  expect(attached()).toEqual([]);
  await settle();
  answer('W1');
  press('a');
  expect(typedInto('W1')).toEqual(['a']);
  unmount();
  const field = document.body.appendChild(document.createElement('input'));
  field.focus();
  render(panel(A));
  await settle();
  answer('W1');
  press('b');
  expect(document.activeElement).toBe(field);
  expect(typedInto('W1')).toEqual(['a']);
  field.remove();
});

test('a request a sleeping body took is not granted again when the session wakes (#964)', () => {
  setPanelsInView(['I1']);
  const { rerender } = render(panel(asleepTask('I1', S1, 'W1')));
  ask('I1');
  expect(takeKeys('I1')).toBe(false);
  rerender(panel(liveTask('I1', 'W5', S1)));
  answer('W5');
  press('x');
  expect(typedInto('W5')).toEqual([]);
  ask('I1');
  press('y');
  expect(typedInto('W5')).toEqual(['y']);
});
