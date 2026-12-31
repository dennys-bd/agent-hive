import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MovedTab } from '../../src/tab-carry';
import { focusPanel, setPanelsInView } from '@/lib/monitor-focus';
import { attached, fakeBridge, liveTask, panel, S1, settle, setUpPanels, tearDownPanels } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// A panel whose session is out in a detached window (#964): one pty, one xterm
beforeEach(setUpPanels);
afterEach(tearDownPanels);

const OUT: MovedTab[] = [{ activity: 'I1', ref: { kind: 'run', ptyId: 'W1' } }];
const A = liveTask('I1', 'W1', S1);
const showWindow = (): HTMLElement => screen.getByRole('button', { name: 'mostrar janela' });

test('no socket opens before the list answers; a pty in it shows the note and opens none (#964)', async () => {
  fakeBridge(OUT);
  render(panel(A));
  expect(attached()).toEqual([]);
  expect(screen.queryByText('aberta em outra janela')).not.toBeInTheDocument();
  await settle();
  expect(screen.getByText('aberta em outra janela')).toBeInTheDocument();
  expect(attached()).toEqual([]);
});

test('the signal that it docked opens the socket, the signal that it left closes it (#964)', async () => {
  const bridge = fakeBridge(OUT);
  render(panel(A));
  await settle();
  await bridge.change([]);
  expect(attached()).toEqual(['W1']);
  expect(screen.queryByText('aberta em outra janela')).not.toBeInTheDocument();
  await bridge.change(OUT);
  expect(attached()).toEqual([]);
  expect(showWindow()).toBeInTheDocument();
});

test('the button shows the window by the activity\'s key and the pty; a window that is gone brings the terminal back (#964)', async () => {
  const user = userEvent.setup();
  const bridge = fakeBridge(OUT);
  render(panel(A));
  await settle();
  await user.click(showWindow());
  expect(bridge.focusTab.mock.calls).toEqual([['I1', 'W1']]);
  expect(bridge.detachedTabs).toHaveBeenCalledTimes(1);
  bridge.setSilently([]);
  bridge.focusTab.mockResolvedValueOnce(false);
  await user.click(showWindow());
  await settle();
  expect(attached()).toEqual(['W1']);
});

test('a refused ask to show the window asks for the list again (#964)', async () => {
  const user = userEvent.setup();
  const bridge = fakeBridge(OUT);
  render(panel(A));
  await settle();
  bridge.setSilently([]);
  bridge.focusTab.mockRejectedValueOnce(new Error('janela não encontrada'));
  await user.click(showWindow());
  await settle();
  expect(attached()).toEqual(['W1']);
});

test('asked for, the panel gives the DOM focus to the button (#964)', async () => {
  fakeBridge(OUT);
  setPanelsInView(['I2', 'I1']);
  render(panel(A));
  await settle();
  act(() => focusPanel('I1'));
  expect(showWindow()).toHaveFocus();
});
