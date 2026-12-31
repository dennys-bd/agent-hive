import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PtyTab } from '@/components/PtyTab';
import type { RunTab } from '@/components/terminal-tabs';
import { FakeTerminal, FakeWebSocket, resetFakes } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// PtyTab in a monitor's panel (#964): the keyboard only on a request it is granted
const STAGE: RunTab = { ptyId: 'W1', kind: 'stage', task: 'I1', title: '#1 Task 1' };
const onExit = vi.fn(); // one function across renders, or the terminal is recreated
interface ViewProps { isFocused: boolean; request?: number; takeKeys?: () => boolean; isAsleep?: boolean }
const view = ({ isFocused, request = 0, takeKeys = () => false, isAsleep = false }: ViewProps) => (
  <PtyTab
    tab={STAGE} label="#1 Task 1 · etapa" active fileLinks={false} fontFamily="ui-monospace, monospace" onExit={onExit}
    isAsleep={isAsleep} panel={{ isFocused, request, takeKeys }}
  />
);
const hasKeys = (): boolean => document.activeElement === FakeTerminal.all[0].textarea;
const cursor = (): unknown => FakeTerminal.all[0].options.cursorInactiveStyle;

beforeEach(() => {
  resetFakes();
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => vi.unstubAllGlobals());

test('a request still pending as it mounts gives it the DOM focus; one it is not granted does not (#964)', () => {
  const { unmount } = render(view({ isFocused: true, request: 1, takeKeys: () => true }));
  expect(hasKeys()).toBe(true);
  unmount();
  resetFakes();
  render(view({ isFocused: true, request: 1 }));
  expect(hasKeys()).toBe(false);
});

test('a new request while it shows is taken; a panel without the focus never asks, and loses the DOM focus as the focus goes (#964)', () => {
  const takeKeys = vi.fn(() => true);
  const { rerender } = render(view({ isFocused: false, takeKeys }));
  expect([takeKeys.mock.calls.length, hasKeys()]).toEqual([0, false]);
  rerender(view({ isFocused: true, request: 1, takeKeys }));
  expect(hasKeys()).toBe(true);
  rerender(view({ isFocused: false, request: 2, takeKeys }));
  expect(hasKeys()).toBe(false);
  expect(takeKeys).toHaveBeenCalledTimes(1);
});

test('without the DOM focus the cursor is solid in the focused panel, hollow in another, and none asleep, where no request is taken (#964)', () => {
  const takeKeys = vi.fn(() => true);
  const { rerender } = render(view({ isFocused: false }));
  expect(cursor()).toBe('outline');
  rerender(view({ isFocused: true }));
  expect(cursor()).toBe('block');
  rerender(view({ isFocused: true, isAsleep: true, request: 1, takeKeys }));
  expect(cursor()).toBe('none');
  expect([takeKeys.mock.calls.length, hasKeys()]).toEqual([0, false]);
});

test('in a panel the cursor shows before the terminal ever had the focus: it is asked for before any output; outside one nothing is written (#964)', () => {
  const { unmount } = render(view({ isFocused: false }));
  expect(FakeTerminal.all[0].written).toEqual(['\x1b[?47l']);
  unmount();
  resetFakes();
  render(<PtyTab tab={STAGE} label="#1 Task 1 · etapa" active fileLinks={false} fontFamily="ui-monospace, monospace" onExit={onExit} />);
  expect(FakeTerminal.all[0].written).toEqual([]);
});

test('outside a panel a shown tab takes the DOM focus by itself, its idle cursor hollow (#964)', () => {
  render(<PtyTab tab={STAGE} label="#1 Task 1 · etapa" active fileLinks={false} fontFamily="ui-monospace, monospace" onExit={onExit} />);
  expect([hasKeys(), cursor()]).toEqual([true, 'outline']);
});
