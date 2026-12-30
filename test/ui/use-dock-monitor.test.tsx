import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { SHARED_SIDEBARS, useDock } from '@/hooks/use-dock';
import { inEveryView, readDockLayout } from '@/lib/dock-layout';

test('with shared sides the monitor starts closed, and a toggle there opens that side in every view (#963)', () => {
  const { result } = renderHook(() => useDock(SHARED_SIDEBARS));
  act(() => result.current.setView('monitor'));
  expect(result.current.layout.open).toEqual({ left: false, right: false });
  act(() => result.current.toggle('left'));
  expect(readDockLayout().open).toEqual(inEveryView({ left: true, right: false }));
  act(() => result.current.toggle('right'));
  expect(readDockLayout().open).toEqual(inEveryView({ left: true, right: true }));
});

test('with shared sides a toggle in another view leaves the monitor equal to it on that side (#963)', () => {
  const { result } = renderHook(() => useDock(SHARED_SIDEBARS));
  act(() => result.current.toggle('left')); // the activities start with the left open: closed everywhere
  expect(readDockLayout().open).toEqual(inEveryView({ left: false, right: false }));
  act(() => result.current.toggle('left'));
  expect(readDockLayout().open).toEqual(inEveryView({ left: true, right: false }));
});

test('kept per view, the monitor opens its side alone (#963)', () => {
  const { result } = renderHook(() => useDock({ left: true, right: true, rightTab: true }));
  act(() => result.current.setView('monitor'));
  act(() => result.current.toggle('right'));
  expect(readDockLayout().open).toEqual({ ...inEveryView({ left: true, right: false }), monitor: { left: false, right: true } });
});
