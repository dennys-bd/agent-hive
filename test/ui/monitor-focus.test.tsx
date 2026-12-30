import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { focusPanel, readMonitorFocus, resetMonitorFocus, setExpanded, setPanelsInView, useMonitorFocus } from '@/lib/monitor-focus';

// Which panel of the monitor has the focus (#963): always one in view, none only with no panel in view.
afterEach(() => resetMonitorFocus());

test('with no panel in view there is no focus; the first list focuses its first panel (#963)', () => {
  expect(readMonitorFocus()).toEqual({ inView: [], isExpanded: false });
  setPanelsInView(['A', 'B']);
  expect(readMonitorFocus()).toEqual({ inView: ['A', 'B'], focused: 'A', isExpanded: false });
});

test('a focused panel still in view keeps the focus; one that left gives it to the first in view, and undoing the filter does not move it back (#963)', () => {
  setPanelsInView(['A', 'B', 'C']);
  focusPanel('C');
  setPanelsInView(['C', 'A']);
  expect(readMonitorFocus().focused).toBe('C');
  setPanelsInView(['B', 'A']);
  expect(readMonitorFocus().focused).toBe('B');
  setPanelsInView(['A', 'B', 'C']);
  expect(readMonitorFocus().focused).toBe('B');
  setPanelsInView([]);
  expect(readMonitorFocus().focused).toBeUndefined();
});

test('focusPanel ignores a panel out of view (#963)', () => {
  setPanelsInView(['A', 'B']);
  const before = readMonitorFocus();
  focusPanel('Z');
  expect(readMonitorFocus()).toBe(before);
});

test('the expansion follows the focus from one panel to another, turns off when the focused panel leaves the view, and stays off with none (#963)', () => {
  setExpanded(true);
  expect(readMonitorFocus().isExpanded).toBe(false);
  setPanelsInView(['A', 'B']);
  setExpanded(true);
  focusPanel('B');
  expect(readMonitorFocus()).toEqual({ inView: ['A', 'B'], focused: 'B', isExpanded: true });
  setPanelsInView(['B', 'C']);
  expect(readMonitorFocus().isExpanded).toBe(true);
  setPanelsInView(['C']);
  expect(readMonitorFocus()).toEqual({ inView: ['C'], focused: 'C', isExpanded: false });
});

test('a reader follows every change; an equal list is the same state, and the list is copied, so a later push does not reach it (#963)', () => {
  const { result } = renderHook(() => useMonitorFocus());
  const keys = ['A', 'B'];
  act(() => setPanelsInView(keys));
  expect(result.current.focused).toBe('A');
  const before = result.current;
  act(() => setPanelsInView(['A', 'B']));
  expect(result.current).toBe(before);
  keys.push('C');
  expect(result.current.inView).toEqual(['A', 'B']);
  act(() => focusPanel('B'));
  expect(result.current.focused).toBe('B');
});
