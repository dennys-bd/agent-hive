import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { paneHint, useHeaderShell } from '@/hooks/use-header-shell';
import type { ViewLayout } from '@/lib/dock-layout';
import { takeSearchFocus } from '@/lib/search-query';
import { taskOf } from './monitor-panel-harness';

// What the header's right icons do (#221, #868, #968)
const LAYOUT: ViewLayout = { docks: { automation: 'left', activities: 'left', monitor: 'left', plugins: 'left', benchmark: 'left', detail: 'right' }, sizes: { left: 30, right: 30 }, open: { left: true, right: true } };
type Args = Parameters<typeof useHeaderShell>[0];
const setSideTab = vi.fn();
const activateTab = vi.fn();
const close = vi.fn();
const shellOf = (extra: Partial<Args> = {}) => renderHook(() => useHeaderShell({
  center: 'activities', current: taskOf('I1'), layout: LAYOUT, isRightHidden: false, sideTab: 'files', setSideTab, activateTab, close, ...extra,
})).result.current;

beforeEach(() => {
  for (const spy of [setSideTab, activateTab, close]) spy.mockClear();
  takeSearchFocus();
});

test('the busca icon opens the pane and asks for its field; the active one closes the side and asks nothing, and no other icon asks (#968)', () => {
  shellOf().panes.pick('search');
  expect([activateTab.mock.calls, setSideTab.mock.calls]).toEqual([[['detail']], [['search']]]);
  expect(takeSearchFocus()).toBe(true);
  shellOf({ sideTab: 'search' }).panes.pick('search');
  expect(close).toHaveBeenCalledExactlyOnceWith('right');
  expect(takeSearchFocus()).toBe(false);
  shellOf().panes.pick('details');
  expect(takeSearchFocus()).toBe(false);
});

test('in the monitor the three panes are on, with or without a panel focused, the shared tab the active one; benchmark has none (#968, #461)', () => {
  const shell = shellOf({ center: 'monitor', current: undefined, sideTab: 'details' });
  expect(shell.panes).toMatchObject({ active: 'details', enabled: { files: true, search: true, details: true, variables: false } });
  act(() => shell.panes.pick('details'));
  expect(close).toHaveBeenCalledExactlyOnceWith('right');
  act(() => shell.panes.pick('files'));
  expect(setSideTab).toHaveBeenCalledExactlyOnceWith('files');
  expect(paneHint('monitor', 'files')).toBeUndefined();
  expect(shellOf({ center: 'benchmark' }).panes).toMatchObject({ active: undefined, enabled: { files: false, search: false, details: false, variables: false } });
  expect(paneHint('benchmark', 'files')).toBe('header.pane.unavailable');
});
