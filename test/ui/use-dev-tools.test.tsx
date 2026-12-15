import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useDevTools } from '@/hooks/use-dev-tools';
import type { DevToolsInfo } from '../../src/types';

// The Developer Tools status on the page (#937), over a fake GET /dev-tools
const INFO: DevToolsInfo = { supported: true, status: 'notAllowed', app: { id: 'com.example.terminal', name: 'Terminal', isHive: false }, losses: 0 };
const UNKNOWN: DevToolsInfo = { supported: true, status: 'unknown' };
const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify(INFO), { status: 200 }));

beforeEach(() => { fetchMock.mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

test('read at load and when the window takes the focus back, with no polling of its own (#937)', async () => {
  const { result, unmount } = renderHook(() => useDevTools());
  expect(result.current.info).toBeUndefined();
  await waitFor(() => expect(result.current.info).toEqual(INFO));
  expect(fetchMock.mock.calls).toEqual([['/dev-tools']]);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  unmount();
  window.dispatchEvent(new Event('focus'));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('a failed request reads as unknown, and known keeps the answer before it (#937)', async () => {
  const { result } = renderHook(() => useDevTools());
  await waitFor(() => expect(result.current.known).toEqual(INFO));
  fetchMock.mockRejectedValueOnce(new TypeError('offline'));
  await act(() => result.current.refresh());
  expect([result.current.info, result.current.known]).toEqual([UNKNOWN, INFO]);
});

test('where the permission does not apply, a failed request changes nothing (#937)', async () => {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ supported: false }), { status: 200 }));
  const { result } = renderHook(() => useDevTools());
  await waitFor(() => expect(result.current.info).toEqual({ supported: false }));
  fetchMock.mockRejectedValueOnce(new TypeError('offline'));
  await act(() => result.current.refresh());
  expect([result.current.info, result.current.known]).toEqual([{ supported: false }, { supported: false }]);
});

test('with no answer before it, known is unknown too (#937)', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('offline'));
  const { result } = renderHook(() => useDevTools());
  await waitFor(() => expect([result.current.info, result.current.known]).toEqual([UNKNOWN, UNKNOWN]));
});
