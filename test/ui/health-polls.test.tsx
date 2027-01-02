import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PROCESSES_POLL_MS, useHealthProcesses } from '@/hooks/use-health-processes';
import { useWorktreesSize, WORKTREES_POLL_MS } from '@/hooks/use-health-worktrees';

const TABLE = { at: 1, ram: 2048, activities: [] };
const SIZE = { size: 4096, measuredAt: 1, unread: [], notRunning: [] };
const answers: Record<string, unknown> = {};
const fetchMock = vi.fn(async (path: string) => new Response(JSON.stringify(answers[path]), { status: 200 }));
const asked = (path: string): number => fetchMock.mock.calls.filter(([url]) => url === path).length;
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(answers, { '/health/processes': TABLE, '/health/worktrees': SIZE });
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('the two polls ask their own route at their own interval, each with its own value, and stop with their last reader (#984)', async () => {
  expect([PROCESSES_POLL_MS, WORKTREES_POLL_MS]).toEqual([5_000, 60_000]);
  const table = renderHook(() => useHealthProcesses());
  const size = renderHook(() => useWorktreesSize());
  await tick();
  expect(table.result.current).toEqual(TABLE);
  expect(size.result.current).toEqual(SIZE);
  await tick(WORKTREES_POLL_MS);
  expect([asked('/health/processes'), asked('/health/worktrees')]).toEqual([13, 2]);
  table.unmount();
  await tick(WORKTREES_POLL_MS);
  expect([asked('/health/processes'), asked('/health/worktrees')]).toEqual([13, 3]);
  size.unmount();
  await tick(WORKTREES_POLL_MS);
  expect(asked('/health/worktrees')).toBe(3);
});

test.each([[{ ok: true }], [[]], [null]])('an answer of another shape, %j, is no value (#984)', async (other) => {
  Object.assign(answers, { '/health/processes': other, '/health/worktrees': other });
  const table = renderHook(() => useHealthProcesses());
  const size = renderHook(() => useWorktreesSize());
  await tick();
  expect([table.result.current, size.result.current]).toEqual([undefined, undefined]);
});
