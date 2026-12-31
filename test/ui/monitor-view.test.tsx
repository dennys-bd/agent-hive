import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  DEFAULT_MONITOR_VIEW, type MonitorView, parseMonitorView, readMonitorView, updateMonitorView, useMonitorView, withAutoPin, withFilter, withLayout,
  withoutPin, withPin, withSection, withShown, withSize, withWorkspaceOpen,
} from '@/lib/monitor-view';
import { readView, resetViewState, VIEW_WRITE_DELAY_MS } from '@/lib/view-state';

// The monitor's persisted state (#963): pure operations, a parser that takes all or nothing, one value under the view state's `monitor`.
const VIEW: MonitorView = {
  pins: [{ activity: 'A', size: '1x1' }, { activity: 'local/hive', size: '2x1' }],
  filter: 'active', columns: 4, shown: { A: { ptyId: 'p1', sessionId: 's1' }, B: { ptyId: 'p2' } }, autoPin: true,
  sections: { machine: { isOpen: true, height: 120 }, daemon: { isOpen: false }, activities: { isOpen: true } },
  collapsedWorkspaces: ['site'],
};
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
const posts = (): unknown[] => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [String(url), JSON.parse(String(init?.body))]);

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  resetViewState();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('nothing saved reads as no pins, the pinned filter, 3 columns, no shown session, autoPin off and every section open (#963)', () => {
  expect(readMonitorView()).toEqual({
    pins: [], filter: 'pinned', columns: 3, shown: {}, autoPin: false,
    sections: { machine: { isOpen: true }, daemon: { isOpen: true }, activities: { isOpen: true } }, collapsedWorkspaces: [],
  });
});

test('each operation returns a new view with its change alone and never touches the one it got (#963)', () => {
  const before = structuredClone(VIEW);
  expect(withPin(VIEW, 'C')).toEqual({ ...VIEW, pins: [...VIEW.pins, { activity: 'C', size: '1x1' }] });
  expect(withoutPin(VIEW, 'A')).toEqual({ ...VIEW, pins: [{ activity: 'local/hive', size: '2x1' }] }); // its shown session stays
  expect(withSize(VIEW, 'A', '2x2')).toEqual({ ...VIEW, pins: [{ activity: 'A', size: '2x2' }, { activity: 'local/hive', size: '2x1' }] });
  expect(withFilter(VIEW, 'needsYou')).toEqual({ ...VIEW, filter: 'needsYou' });
  expect(withAutoPin(VIEW, false)).toEqual({ ...VIEW, autoPin: false });
  expect(withShown(VIEW, 'B', { ptyId: 'p3', sessionId: 's3' })).toEqual({ ...VIEW, shown: { ...VIEW.shown, B: { ptyId: 'p3', sessionId: 's3' } } });
  expect(withLayout(VIEW, [{ activity: 'local/hive', size: '1x2' }], 2)).toEqual({ ...VIEW, pins: [{ activity: 'local/hive', size: '1x2' }], columns: 2 });
  expect(withSection(VIEW, 'machine', { isOpen: false })).toEqual({ ...VIEW, sections: { ...VIEW.sections, machine: { isOpen: false, height: 120 } } });
  expect(withSection(VIEW, 'daemon', { height: 80 })).toEqual({ ...VIEW, sections: { ...VIEW.sections, daemon: { isOpen: false, height: 80 } } });
  expect(VIEW).toEqual(before);
});

test('an operation that changes nothing returns the same view (#963)', () => {
  const same = [
    withPin(VIEW, 'A'), withoutPin(VIEW, 'C'), withSize(VIEW, 'A', '1x1'), withSize(VIEW, 'C', '2x2'), withFilter(VIEW, 'active'), withAutoPin(VIEW, true),
    withShown(VIEW, 'A', { ptyId: 'p1', sessionId: 's1' }), withShown(VIEW, 'B', { ptyId: 'p2' }), withLayout(VIEW, structuredClone(VIEW.pins), 4), withSection(VIEW, 'machine', { height: 120 }),
  ];
  for (const view of same) expect(view).toBe(VIEW);
});

test('parseMonitorView rebuilds a right value from its known keys, a missing field with its own default (#963)', () => {
  expect(parseMonitorView({ ...VIEW, extra: 1 })).toEqual(VIEW);
  expect(parseMonitorView({ pins: VIEW.pins })).toEqual({ ...DEFAULT_MONITOR_VIEW, pins: VIEW.pins });
  expect(parseMonitorView({ sections: { daemon: { isOpen: false } } })).toEqual({ ...DEFAULT_MONITOR_VIEW, sections: { ...DEFAULT_MONITOR_VIEW.sections, daemon: { isOpen: false } } });
  expect(parseMonitorView({ sections: { machine: { isOpen: true, height: 90_000 } } }).sections.machine.height).toBe(90_000); // clamped when drawn, not here
});

test('a shown session is read by either id: a kept session whose run is gone has no pty (#964)', () => {
  const shown = { A: { sessionId: 's1' }, B: { ptyId: 'p2' }, C: { ptyId: 'p3', sessionId: 's3' } };
  expect(parseMonitorView({ ...VIEW, shown }).shown).toEqual(shown);
});

test('anything but a plain object, or one malformed field, reads as the defaults whole (#963)', () => {
  const bad: unknown[] = [
    undefined, null, 42, 'x', [VIEW],
    { ...VIEW, filter: 'all' }, { ...VIEW, columns: 5 }, { ...VIEW, columns: '3' }, { ...VIEW, autoPin: 'yes' },
    { ...VIEW, pins: {} }, { ...VIEW, pins: ['A'] }, { ...VIEW, pins: [{ size: '1x1' }] }, { ...VIEW, pins: [{ activity: '', size: '1x1' }] },
    { ...VIEW, pins: [{ activity: 'A', size: '3x3' }] }, { ...VIEW, pins: [{ activity: 'A', size: '1x1' }, { activity: 'A', size: '2x1' }] },
    { ...VIEW, shown: [] }, { ...VIEW, shown: { A: {} } }, { ...VIEW, shown: { A: { ptyId: 'p1', sessionId: 7 } } },
    { ...VIEW, shown: { A: { ptyId: '', sessionId: 's1' } } }, { ...VIEW, shown: { A: { ptyId: 7, sessionId: 's1' } } }, { ...VIEW, shown: { A: { sessionId: '' } } },
    { ...VIEW, sections: [] }, { ...VIEW, sections: { machine: { height: 100 } } }, { ...VIEW, sections: { machine: { isOpen: true, height: 0 } } },
    { ...VIEW, sections: { machine: { isOpen: true, height: Number.NaN } } }, { ...VIEW, sections: { machine: { isOpen: true, height: '90' } } },
  ];
  for (const value of bad) expect(parseMonitorView(value), JSON.stringify(value)).toEqual(DEFAULT_MONITOR_VIEW);
});

test('a pin, a filter, a size and a shown session are in the value posted for monitor, and read back from it (#963)', async () => {
  updateMonitorView((view) => withPin(view, 'A'));
  updateMonitorView((view) => withFilter(view, 'needsYou'));
  updateMonitorView((view) => withSize(view, 'A', '2x1'));
  updateMonitorView((view) => withShown(view, 'A', { ptyId: 'p1', sessionId: 's1' }));
  const written = readMonitorView();
  expect(written).toEqual({ ...DEFAULT_MONITOR_VIEW, pins: [{ activity: 'A', size: '2x1' }], filter: 'needsYou', shown: { A: { ptyId: 'p1', sessionId: 's1' } } });
  await vi.advanceTimersByTimeAsync(VIEW_WRITE_DELAY_MS);
  expect(posts()).toEqual([['/view-state/monitor', { value: written }]]);
  const stored: unknown = JSON.parse(JSON.stringify(readView('monitor')));
  resetViewState();
  expect(readMonitorView()).toEqual(DEFAULT_MONITOR_VIEW);
  resetViewState({ monitor: stored });
  expect(readMonitorView()).toEqual(written);
});

test('two readers follow one update; an update that changes nothing keeps their view and posts nothing (#963)', async () => {
  const first = renderHook(() => useMonitorView());
  const second = renderHook(() => useMonitorView());
  act(() => updateMonitorView((view) => withoutPin(view, 'A')));
  await vi.advanceTimersByTimeAsync(VIEW_WRITE_DELAY_MS);
  expect(posts()).toEqual([]);
  act(() => updateMonitorView((view) => withPin(view, 'A')));
  expect(first.result.current.pins).toEqual([{ activity: 'A', size: '1x1' }]);
  expect(second.result.current).toBe(first.result.current);
});

test('withWorkspaceOpen closes and opens one workspace\'s group, and returns the same view when nothing changes (#969)', () => {
  const before = structuredClone(VIEW);
  expect(withWorkspaceOpen(VIEW, 'hive', false)).toEqual({ ...VIEW, collapsedWorkspaces: ['site', 'hive'] });
  expect(withWorkspaceOpen(VIEW, 'site', true)).toEqual({ ...VIEW, collapsedWorkspaces: [] });
  expect(withWorkspaceOpen(VIEW, 'site', false)).toBe(VIEW);
  expect(withWorkspaceOpen(VIEW, 'hive', true)).toBe(VIEW);
  expect(VIEW).toEqual(before);
});

test('a value stored before collapsedWorkspaces keeps its pins; a malformed one reads as the defaults whole (#969)', () => {
  const { collapsedWorkspaces: _, ...older } = VIEW;
  expect(parseMonitorView(older)).toEqual({ ...VIEW, collapsedWorkspaces: [] });
  for (const bad of ['site', {}, [''], [7], null]) expect(parseMonitorView({ ...VIEW, collapsedWorkspaces: bad }), JSON.stringify(bad)).toEqual(DEFAULT_MONITOR_VIEW);
});
