import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { useActivity } from '@/hooks/use-activity';
import { useDock } from '@/hooks/use-dock';
import type { Activity } from '@/lib/activities';
import { DEFAULT_DOCK_LAYOUT, inEveryView } from '@/lib/dock-layout';
import { openNewWorkspace, resetNewWorkspace, startCreation, useIsFresh } from '@/lib/new-workspace';
import { askForSession, askForWorkspace } from '@/lib/open-workspace';
import { resetViewState } from '@/lib/view-state';
import type { SidebarsPerView } from '../../src/types';
import { localPairOf } from '../fixtures/work';

const PER_VIEW: SidebarsPerView = { left: true, right: true, rightTab: true };
const SHARED: SidebarsPerView = { left: false, right: false, rightTab: false };
// The dock and the selection as MainDock wires them (#821): the dock holds the view
const useBoth = (perView: SidebarsPerView) => {
  const dock = useDock(perView);
  return { dock, selection: useActivity([], vi.fn(), dock) };
};

test('the center starts on Atividades with nothing picked, the dock\'s view, so the window opens on Home (#746, #821)', () => {
  const { result } = renderHook(() => useBoth(SHARED));
  expect([result.current.selection.center, result.current.dock.view]).toEqual(['activities', 'activities']);
  expect(result.current.selection.current).toBeUndefined();
});

test('switching views sets the dock\'s view and shows the view\'s tab without opening a closed left side, per view or shared (#533, #821)', () => {
  for (const perView of [PER_VIEW, SHARED]) {
    resetViewState({ dockLayout: { ...DEFAULT_DOCK_LAYOUT, open: inEveryView({ left: false, right: false }) } });
    const { result, unmount } = renderHook(() => useBoth(perView));
    act(() => result.current.selection.activateTab('automation'));
    expect([result.current.selection.center, result.current.dock.view]).toEqual(['automation', 'automation']);
    expect(result.current.dock.layout.open.left).toBe(false);
    expect(result.current.dock.active).toEqual({ left: 'automation' }); // shown once the side is reopened (#612)
    act(() => result.current.selection.activateTab('activities'));
    expect(result.current.dock.layout.open.left).toBe(false);
    unmount();
  }
});

test('any other dock tab still activates: Detalhes opens its side and the view stays (#452, #821)', () => {
  resetViewState();
  const { result } = renderHook(() => useBoth(SHARED));
  act(() => result.current.selection.activateTab('detail'));
  expect(result.current.dock.layout.open.right).toBe(true);
  expect(result.current.selection.center).toBe('activities');
});

test("plugins is a view as the other two: its tab sets the center and the dock's view without opening a closed left side (#313)", () => {
  resetViewState({ dockLayout: { ...DEFAULT_DOCK_LAYOUT, open: inEveryView({ left: false, right: false }) } });
  const { result } = renderHook(() => useBoth(PER_VIEW));
  act(() => result.current.selection.activateTab('plugins'));
  expect([result.current.selection.center, result.current.dock.view]).toEqual(['plugins', 'plugins']);
  expect(result.current.dock.layout.open.left).toBe(false);
  expect(result.current.dock.active).toEqual({ left: 'plugins' });
});

test("benchmark is a view as the others: its tab sets the center and the dock's view without opening a closed left side (#461)", () => {
  resetViewState({ dockLayout: { ...DEFAULT_DOCK_LAYOUT, open: inEveryView({ left: false, right: false }) } });
  const { result } = renderHook(() => useBoth(PER_VIEW));
  act(() => result.current.selection.activateTab('benchmark'));
  expect([result.current.selection.center, result.current.dock.view]).toEqual(['benchmark', 'benchmark']);
  expect(result.current.dock.layout.open.left).toBe(false);
  expect(result.current.dock.active).toEqual({ left: 'benchmark' });
});

test('a session asked for from Settings opens its run\'s tab on its activity (#1410)', () => {
  const local: Activity = { kind: 'local', ...localPairOf('hive'), workspace: 'hive', runs: [{ ptyId: 'r1', label: 'Claude', kind: 'session' }], sessions: [], kept: [] };
  const list = [local];
  const { result } = renderHook(() => {
    const dock = useDock(SHARED);
    return { dock, selection: useActivity(list, vi.fn(), dock) };
  });
  act(() => { result.current.selection.activateTab('automation'); });
  act(() => { askForSession({ activityId: local.activity.id, runId: 'r1' }); });
  const { center, current, request } = result.current.selection;
  expect([center, current?.activity.workspace, request]).toMatchObject(['activities', 'hive', { tab: { kind: 'run', ptyId: 'r1' } }]);
});

test('an asked workspace opens on its local activity once it is listed, and only once (#1400)', () => {
  const local = (workspace: string): Activity => ({ kind: 'local', ...localPairOf(workspace), workspace, runs: [], sessions: [], kept: [] });
  const { result, rerender } = renderHook(({ list }: { list: Activity[] }) => {
    const dock = useDock(SHARED);
    return { dock, selection: useActivity(list, vi.fn(), dock) };
  }, { initialProps: { list: [local('hive')] } });
  act(() => { result.current.selection.activateTab('automation'); askForWorkspace('api'); });
  expect(result.current.selection.current).toBeUndefined();
  rerender({ list: [local('hive'), local('api')] });
  expect([result.current.selection.center, result.current.selection.current?.activity.workspace]).toEqual(['activities', 'api']);
  act(() => { result.current.selection.pick('local/hive'); });
  rerender({ list: [local('hive'), local('api')] });
  expect(result.current.selection.current?.activity.workspace).toBe('hive');
});

const emptyLocal = { kind: 'local', ...localPairOf('api'), workspace: 'api', runs: [], sessions: [], kept: [] };
test.each([
  ['a live run', { ...emptyLocal, runs: [{ ptyId: 'p1' }] }],
  ['a kept session', { ...emptyLocal, kept: [{}] }],
  ['a kept terminal', { ...emptyLocal, terminals: [{}] }],
  ["a task's activity", { ...emptyLocal, kind: 'task', task: { item: { itemId: 'I1' } } }],
])('a workspace is no longer new once %s is in it (#1400)', async (_what, started) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })));
  const { result, rerender } = renderHook(({ list }: { list: unknown[] }) => {
    const dock = useDock(SHARED);
    useActivity(list as Activity[], vi.fn(), dock);
    return useIsFresh('api');
  }, { initialProps: { list: [emptyLocal] as unknown[] } });
  await act(async () => { openNewWorkspace(); startCreation({ name: 'api', parent: '/', machine: 'local' }); });
  await waitFor(() => expect(result.current).toBe(true));
  rerender({ list: [started] });
  await waitFor(() => expect(result.current).toBe(false));
  resetNewWorkspace();
  vi.unstubAllGlobals();
});
