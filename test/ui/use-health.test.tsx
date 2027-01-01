import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HEALTH_POLL_MS, useHealth } from '@/hooks/use-health';

const snapshot = (pressure: 'normal' | 'high' = 'high') => ({ machine: { platform: 'darwin', pressure }, daemon: { pid: 1, uptime: 1 }, history: { cpu: [], memory: [] } });
const answer = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<(path: string) => Promise<Response>>();
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const slow = (): ((response: Response) => void) => {
  let settle!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { settle = resolve; }));
  return (response) => settle(response);
};

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset().mockImplementation(async () => answer(snapshot()));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('reads GET /health at once, then every 10 s; a second reader adds none; the last unmount stops it (#983)', async () => {
  const first = renderHook(() => useHealth());
  expect(fetchMock.mock.calls).toEqual([['/health']]);
  const second = renderHook(() => useHealth());
  await tick();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(first.result.current).toEqual(snapshot());
  expect(second.result.current).toBe(first.result.current);
  expect(HEALTH_POLL_MS).toBe(10_000);
  await tick(HEALTH_POLL_MS);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  first.unmount();
  await tick(HEALTH_POLL_MS);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  second.unmount();
  await tick(3 * HEALTH_POLL_MS);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test('a tick while a read is in flight sends nothing (#983)', async () => {
  const settle = slow();
  const { result } = renderHook(() => useHealth());
  await tick(3 * HEALTH_POLL_MS);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  settle(answer(snapshot()));
  await tick(HEALTH_POLL_MS);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(result.current).toEqual(snapshot());
});

test.each<[string, () => Promise<Response>]>([
  ['a rejected fetch', () => Promise.reject(new Error('down'))],
  ['an error status', async () => answer(snapshot(), 500)],
  ['a catch-all ok', async () => answer({ ok: true })],
  ['an array', async () => answer([])],
  ['null', async () => answer(null)],
  ['no daemon', async () => answer({ ...snapshot(), daemon: undefined })],
  ['a history with no series', async () => answer({ ...snapshot(), history: {} })],
])('%s after a good read gives undefined, and the next good read recovers (#983)', async (_name, bad) => {
  const { result } = renderHook(() => useHealth());
  await tick();
  expect(result.current).toEqual(snapshot());
  fetchMock.mockImplementationOnce(bad);
  await tick(HEALTH_POLL_MS);
  expect(result.current).toBeUndefined();
  await tick(HEALTH_POLL_MS);
  expect(result.current).toEqual(snapshot());
});

test('an answer landing after the last unmount is not shown to the next reader, which reads again (#983)', async () => {
  const settle = slow();
  renderHook(() => useHealth()).unmount();
  const next = slow();
  const { result } = renderHook(() => useHealth());
  expect(fetchMock).toHaveBeenCalledTimes(2);
  settle(answer(snapshot()));
  await tick();
  expect(result.current).toBeUndefined();
  next(answer(snapshot('normal')));
  await tick();
  expect(result.current).toEqual(snapshot('normal'));
});

test('a value read before the last unmount is gone at the next mount, StrictMode included (#983)', async () => {
  const before = renderHook(() => useHealth());
  await tick();
  before.unmount();
  const { result } = renderHook(() => useHealth(), { wrapper: StrictMode });
  expect(result.current).toBeUndefined();
  await tick();
  expect(result.current).toEqual(snapshot());
});
