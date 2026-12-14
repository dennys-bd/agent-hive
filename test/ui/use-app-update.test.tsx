import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { parseUpdateState, useUpdateState } from '@/hooks/use-app-update';

const AVAILABLE = { kind: 'available', version: '0.2.0', url: 'https://github.com/acme/hive/releases/tag/v0.2.0', downloadFailed: false } as const;
const NONE = { kind: 'none' } as const;

// window.hive as the preload exposes it: the state at load, and the one listener window:update calls
function fakeBridge(atLoad: unknown) {
  let listener: ((state: unknown) => void) | undefined;
  const off = vi.fn();
  vi.stubGlobal('hive', {
    updateState: vi.fn(() => (atLoad instanceof Promise ? atLoad : Promise.resolve(atLoad))),
    onUpdate: vi.fn((callback: (state: unknown) => void) => { listener = callback; return off; }),
  });
  return { off, send: (state: unknown): void => { act(() => listener?.(state)); } };
}

afterEach(() => vi.unstubAllGlobals());

test('parseUpdateState keeps none and complete available, downloading and ready states, and drops anything else (#1165, #1166)', () => {
  const url = AVAILABLE.url;
  expect(parseUpdateState(NONE)).toEqual(NONE);
  expect(parseUpdateState({ ...AVAILABLE, extra: 1 })).toEqual(AVAILABLE);
  expect(parseUpdateState({ ...AVAILABLE, downloadFailed: true })).toEqual({ ...AVAILABLE, downloadFailed: true });
  expect(parseUpdateState({ kind: 'downloading', version: '0.2.0', url })).toEqual({ kind: 'downloading', version: '0.2.0', url });
  expect(parseUpdateState({ kind: 'downloading', version: '0.2.0', url, percent: 42 })).toEqual({ kind: 'downloading', version: '0.2.0', url, percent: 42 });
  expect(parseUpdateState({ kind: 'ready', version: '0.2.0', url, extra: 1 })).toEqual({ kind: 'ready', version: '0.2.0', url });
  for (const bad of [
    undefined, null, 'none', {}, { kind: 'available', version: '0.2.0' }, { kind: 'available', version: 2, url, downloadFailed: false },
    { kind: 'available', version: '0.2.0', url }, { kind: 'available', version: '0.2.0', url, downloadFailed: 'no' },
    { kind: 'downloading', version: '0.2.0', url, percent: 101 }, { kind: 'downloading', version: '0.2.0', url, percent: '42' },
    { kind: 'ready' }, { kind: 'ready', version: '0.2.0' }, { kind: 'later', version: '0.2.0', url },
  ]) {
    expect(parseUpdateState(bad)).toBeUndefined();
  }
});

test('a plain browser, and a bridge without onUpdate, read none (#1165)', () => {
  expect(renderHook(() => useUpdateState()).result.current).toEqual(NONE);
  vi.stubGlobal('hive', {});
  expect(renderHook(() => useUpdateState()).result.current).toEqual(NONE);
});

test('it reads the state at load, then follows each change and ignores a malformed one; unmounted it unsubscribes (#1165)', async () => {
  const bridge = fakeBridge(AVAILABLE);
  const { result, unmount } = renderHook(() => useUpdateState());
  await waitFor(() => expect(result.current).toEqual(AVAILABLE));
  bridge.send({ kind: 'available' });
  expect(result.current).toEqual(AVAILABLE);
  bridge.send(NONE);
  expect(result.current).toEqual(NONE);
  unmount();
  expect(bridge.off).toHaveBeenCalledTimes(1);
});

test('a change that comes before the answer at load wins over it (#1165)', async () => {
  let answer: (state: unknown) => void = () => undefined;
  const bridge = fakeBridge(new Promise((resolve) => { answer = resolve; }));
  const { result } = renderHook(() => useUpdateState());
  bridge.send(AVAILABLE);
  await act(async () => answer(NONE));
  expect(result.current).toEqual(AVAILABLE);
});
