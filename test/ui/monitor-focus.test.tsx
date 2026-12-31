import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { closePicker, focusPanel, followFocus, openPicker, readMonitorFocus, resetMonitorFocus, setExpanded, setPanelsInView, takeKeys, useMonitorFocus } from '@/lib/monitor-focus';

// Which panel of the monitor has the focus (#963): always one in view, none only with no panel in view.
afterEach(() => resetMonitorFocus());

test('with no panel in view there is no focus; the first list focuses its first panel (#963)', () => {
  expect(readMonitorFocus()).toEqual({ inView: [], isExpanded: false, isPicking: false, keysRequest: 0 });
  setPanelsInView(['A', 'B']);
  expect(readMonitorFocus()).toEqual({ inView: ['A', 'B'], focused: 'A', isExpanded: false, isPicking: false, keysRequest: 0 });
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
  expect(readMonitorFocus()).toEqual({ inView: ['A', 'B'], focused: 'B', isExpanded: true, isPicking: false, keysRequest: 1 });
  setPanelsInView(['B', 'C']);
  expect(readMonitorFocus().isExpanded).toBe(true);
  setPanelsInView(['C']);
  expect(readMonitorFocus()).toEqual({ inView: ['C'], focused: 'C', isExpanded: false, isPicking: false, keysRequest: 1 });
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

test('each focusPanel asks for the keys, on the focused panel too; they are taken once, and only for the focused panel (#964)', () => {
  setPanelsInView(['A', 'B']);
  expect(takeKeys('A')).toBe(false); // focused by the list, not by the user
  focusPanel('A');
  expect(readMonitorFocus().keysRequest).toBe(1);
  expect([takeKeys('B'), takeKeys('A'), takeKeys('A')]).toEqual([false, true, false]);
  focusPanel('A');
  expect(readMonitorFocus().keysRequest).toBe(2);
  expect(takeKeys('A')).toBe(true);
});

test('a request not taken yet goes when the focus moves by itself, and stays while its panel is in view (#964)', () => {
  setPanelsInView(['A', 'B', 'C']);
  focusPanel('B');
  setPanelsInView(['B', 'C']);
  expect(takeKeys('B')).toBe(true);
  focusPanel('B');
  setPanelsInView(['C']);
  expect(readMonitorFocus().focused).toBe('C');
  expect(takeKeys('C')).toBe(false);
});

test('followFocus moves the focus with no request, drops a pending one, keeps the expansion, and ignores the focused key and one out of view (#965)', () => {
  setPanelsInView(['A', 'B']);
  focusPanel('A');
  setExpanded(true);
  followFocus('B');
  expect(readMonitorFocus()).toEqual({ inView: ['A', 'B'], focused: 'B', isExpanded: true, isPicking: false, keysRequest: 1 });
  expect(takeKeys('B')).toBe(false);
  focusPanel('B');
  const before = readMonitorFocus();
  followFocus('B');
  followFocus('Z');
  expect(readMonitorFocus()).toBe(before);
  expect(takeKeys('B')).toBe(true);
});

test('openPicker focuses the panel and asks for no keyboard, which the field takes; one out of view opens nothing (#973)', () => {
  setPanelsInView(['A', 'B']);
  focusPanel('A'); // a request not taken yet: the terminal would take the keyboard from the field
  openPicker('B');
  expect(readMonitorFocus()).toEqual({ inView: ['A', 'B'], focused: 'B', isExpanded: false, isPicking: true, keysRequest: 1 });
  expect(takeKeys('B')).toBe(false);
  closePicker();
  expect(readMonitorFocus()).toMatchObject({ focused: 'B', isPicking: false });
  const before = readMonitorFocus();
  closePicker();
  openPicker('Z');
  expect(readMonitorFocus()).toBe(before);
});

test('the picker closes when the focus moves, by whatever moves it, and stays while its panel keeps it (#973)', () => {
  const isPicking = (): boolean => readMonitorFocus().isPicking;
  setPanelsInView(['A', 'B']);
  openPicker('A');
  setPanelsInView(['B', 'A']);
  expect(isPicking()).toBe(true);
  focusPanel('B');
  expect(isPicking()).toBe(false);
  openPicker('B');
  followFocus('A');
  expect(isPicking()).toBe(false);
  openPicker('A');
  setPanelsInView(['B']);
  expect(isPicking()).toBe(false);
});
