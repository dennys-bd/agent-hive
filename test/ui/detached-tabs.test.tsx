import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { MovedTab } from '../../src/tab-carry';
import { isDetached, refreshDetachedTabs, useDetachedTabs } from '@/lib/detached-tabs';

// The tabs out in detached windows as this page knows them (#964)
const W1: MovedTab = { activity: 'I1', ref: { kind: 'run', ptyId: 'W1' } };
const SPLIT: MovedTab = {
  activity: 'I2',
  ref: { kind: 'run', ptyId: 'W2', panes: { root: { kind: 'split', axis: 'row', children: [{ kind: 'pane', ptyId: 'W2' }, { kind: 'pane', ptyId: 'W3' }], sizes: [50, 50] }, focused: 'W2' } },
};

// Each ask waits for the test to answer it, in any order
function fakeBridge() {
  const asks: { answer(tabs: MovedTab[]): void; refuse(): void }[] = [];
  let signal: (() => void) | undefined;
  const off = vi.fn();
  const onDetachedChanged = vi.fn((callback: () => void) => { signal = callback; return off; });
  const detachedTabs = vi.fn(() => new Promise<MovedTab[]>((resolve, reject) => {
    asks.push({ answer: resolve, refuse: () => reject(new Error('janela não encontrada')) });
  }));
  vi.stubGlobal('hive', { detachedTabs, onDetachedChanged });
  return { asks, off, onDetachedChanged, signal: () => act(() => signal?.()) };
}

afterEach(() => vi.unstubAllGlobals());

test('it reads nothing until the first answer, then asks again at each signal (#964)', async () => {
  const bridge = fakeBridge();
  const { result } = renderHook(() => useDetachedTabs());
  expect(result.current).toBeUndefined();
  await act(async () => bridge.asks[0].answer([W1]));
  expect(result.current).toEqual([W1]);
  bridge.signal();
  expect(result.current).toEqual([W1]); // the old list stands until the new one comes
  await act(async () => bridge.asks[1].answer([]));
  expect(result.current).toEqual([]);
});

test('of two asks in flight only the later one\'s answer counts, whatever the order (#964)', async () => {
  const bridge = fakeBridge();
  const { result } = renderHook(() => useDetachedTabs());
  bridge.signal();
  await act(async () => bridge.asks[1].answer([SPLIT]));
  await act(async () => bridge.asks[0].answer([W1]));
  expect(result.current).toEqual([SPLIT]);
});

test('readers share one subscription; the last one leaving ends it and forgets the list, an answer still in flight included (#964)', async () => {
  const bridge = fakeBridge();
  const first = renderHook(() => useDetachedTabs());
  const second = renderHook(() => useDetachedTabs());
  expect(bridge.onDetachedChanged).toHaveBeenCalledTimes(1);
  await act(async () => bridge.asks[0].answer([W1]));
  expect(second.result.current).toEqual([W1]);
  first.unmount();
  expect(bridge.off).not.toHaveBeenCalled();
  bridge.signal();
  second.unmount();
  expect(bridge.off).toHaveBeenCalledTimes(1);
  await act(async () => bridge.asks[1].answer([SPLIT]));
  const third = renderHook(() => useDetachedTabs());
  expect(third.result.current).toBeUndefined();
  expect(bridge.asks).toHaveLength(3);
});

test('refreshDetachedTabs asks again (#964)', async () => {
  const bridge = fakeBridge();
  const { result } = renderHook(() => useDetachedTabs());
  await act(async () => bridge.asks[0].answer([W1]));
  act(() => refreshDetachedTabs());
  await act(async () => bridge.asks[1].answer([]));
  expect(result.current).toEqual([]);
});

test('with no bridge, one without the signal, or a refused ask, no tab is out (#964)', async () => {
  const plain = renderHook(() => useDetachedTabs());
  expect(plain.result.current).toEqual([]);
  plain.unmount();
  vi.stubGlobal('hive', {});
  const old = renderHook(() => useDetachedTabs());
  expect(old.result.current).toEqual([]);
  old.unmount();
  const bridge = fakeBridge();
  const refused = renderHook(() => useDetachedTabs());
  bridge.asks[0].refuse();
  await waitFor(() => expect(refused.result.current).toEqual([]));
});

test('a pty is out when a tab of its activity shows it, a split tab\'s panes included (#964)', () => {
  const tabs = [W1, SPLIT];
  expect([isDetached(tabs, 'I1', 'W1'), isDetached(tabs, 'I2', 'W2'), isDetached(tabs, 'I2', 'W3')]).toEqual([true, true, true]);
  expect([isDetached(tabs, 'I2', 'W1'), isDetached(tabs, 'I1', 'W9'), isDetached([], 'I1', 'W1')]).toEqual([false, false, false]);
});
