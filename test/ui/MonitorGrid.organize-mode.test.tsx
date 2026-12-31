import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { type MonitorSlotProps, useMonitorDock } from '@/components/monitor/monitor-dock';
import { type Activity, activityKey } from '@/lib/activities';
import { runShortcut } from '@/lib/dock-layout';
import { focusPanel, readMonitorFocus } from '@/lib/monitor-focus';
import { readIsOrganizing, readMonitorView, readStoredMonitorView, startOrganizing, updateMonitorView, withLayout, withPin } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';
import { MONITOR_ACTIVITIES } from './monitor-fixtures.js';
import { KEYS, manyTasks, measure, pin, posts, setUpPanels, SLOT, tearDownPanels } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// organizar as a mode (#967): what enters it, what leaves it, and which keys are dead in it
beforeEach(setUpPanels);
afterEach(() => {
  setShortcuts({});
  tearDownPanels();
});

const Dock = (props: MonitorSlotProps) => useMonitorDock(props).center;
const dock = (activities: readonly Activity[], props: Partial<MonitorSlotProps> = {}) => <Dock isShown activities={activities} sideTab="files" {...SLOT} {...props} />;
const ORGANIZE = { key: 'O', code: 'KeyO', ctrlKey: true, shiftKey: true };
const hit = (init: KeyboardEventInit, target: Element = document.body): boolean => fireEvent.keyDown(target, init);
const pressEscape = (target?: Element, init: KeyboardEventInit = {}): boolean => hit({ key: 'Escape', code: 'Escape', ...init }, target);
const pinned = (): string[] => readMonitorView().pins.map(({ activity }) => activity);
function place(name: string, value: string): Element {
  const element = document.body.appendChild(document.createElement('div'));
  element.setAttribute(name, value);
  onTestFinished(() => element.remove());
  return element;
}

test('the key enters and concludes, once per press, and from the search too (#967)', () => {
  render(dock(manyTasks(1)));
  measure();
  expect(hit(ORGANIZE)).toBe(false);
  expect(readIsOrganizing()).toBe(true);
  expect(hit({ ...ORGANIZE, repeat: true })).toBe(false);
  expect(readIsOrganizing()).toBe(true);
  act(() => updateMonitorView((view) => withPin(view, 'I1')));
  hit(ORGANIZE);
  expect(readIsOrganizing()).toBe(false);
  expect(readStoredMonitorView().pins).toEqual([{ activity: 'I1', size: '1x1' }]);
  act(() => runShortcut('monitorOrganize'));
  expect(readIsOrganizing()).toBe(true);
});

test('the key does nothing under another view, in a dialog or turned off (#967)', () => {
  const { rerender } = render(dock([], { isShown: false }));
  expect(hit(ORGANIZE)).toBe(true);
  rerender(dock([]));
  expect(hit(ORGANIZE, place('role', 'dialog'))).toBe(true);
  setShortcuts({ monitorOrganize: null });
  expect(hit(ORGANIZE)).toBe(true);
  expect(readIsOrganizing()).toBe(false);
});

test('another view, and the dock going away, drop the draft (#967)', () => {
  const activities = manyTasks(1);
  const { rerender, unmount } = render(dock(activities));
  hit(ORGANIZE);
  act(() => updateMonitorView((view) => withPin(view, 'I1')));
  rerender(dock(activities, { isShown: false }));
  expect([readIsOrganizing(), pinned()]).toEqual([false, []]);
  rerender(dock(activities));
  hit(ORGANIZE);
  unmount();
  expect(readIsOrganizing()).toBe(false);
});

test('Escape alone drops the draft (#967)', () => {
  pin('I1');
  render(dock(manyTasks(2)));
  hit(ORGANIZE);
  act(() => updateMonitorView((view) => withPin(view, 'I2')));
  for (const init of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }]) pressEscape(undefined, init);
  expect(readIsOrganizing()).toBe(true);
  pressEscape();
  expect([readIsOrganizing(), pinned()]).toEqual([false, ['I1']]);
});

test('an Escape that is something else\'s stays in the mode: a dialog, a menu, a terminal, a prevented one, Settings (#967)', () => {
  render(dock([]));
  hit(ORGANIZE);
  pressEscape(place('role', 'dialog'));
  pressEscape(place('role', 'menu'));
  pressEscape(place('class', 'xterm'));
  const taker = place('data-taker', '');
  taker.addEventListener('keydown', (event) => event.preventDefault());
  pressEscape(taker);
  const settings = place('data-settings-page', '');
  const closeSettings = (): void => settings.remove(); // as the page does: on the document, preventing nothing
  document.addEventListener('keydown', closeSettings, { once: true });
  pressEscape();
  expect(readIsOrganizing()).toBe(true);
  pressEscape();
  expect(readIsOrganizing()).toBe(false);
});

test('in the mode the monitor\'s other keys go through untouched, and an operation run from the search does nothing either (#967)', () => {
  setShortcuts({ monitorActive: 'CmdOrCtrl+Alt+Shift+2' });
  pin('I1', 'I2');
  render(dock(manyTasks(2)));
  measure();
  act(() => focusPanel('I1'));
  hit(ORGANIZE);
  const before = readMonitorFocus();
  const filter = { key: '@', code: 'Digit2', ctrlKey: true, altKey: true, shiftKey: true };
  expect([{ key: '2', code: 'Digit2', altKey: true }, filter, KEYS.open, KEYS.expand, KEYS.sleep].map((init) => hit(init))).toEqual([true, true, true, true, true]);
  act(() => { for (const id of ['monitorActive', 'monitorOpen', 'monitorExpand', 'monitorSleep'] as const) runShortcut(id); });
  expect(readMonitorFocus()).toEqual(before);
  expect([readMonitorView().filter, posts()]).toEqual(['pinned', []]);
  hit(ORGANIZE);
  expect(hit(filter)).toBe(false);
  expect(readMonitorView().filter).toBe('active');
});

test('restaurar puts the pins in the sidebar\'s order, workspace by workspace, 1x1 on 3 columns, and still waits for concluir (#967)', async () => {
  const user = userEvent.setup();
  const of = (workspace: string): string[] => MONITOR_ACTIVITIES.filter(({ activity }) => activity.workspace === workspace).map(activityKey);
  const reversed = MONITOR_ACTIVITIES.map(activityKey).reverse();
  updateMonitorView((view) => withLayout(view, reversed.map((activity) => ({ activity, size: '2x1' })), 4));
  startOrganizing();
  render(dock(MONITOR_ACTIVITIES));
  await user.click(screen.getByRole('button', { name: 'restaurar' }));
  expect(readMonitorView().pins).toEqual([...of('hive'), ...of('site')].map((activity) => ({ activity, size: '1x1' })));
  expect(readMonitorView().columns).toBe(3);
  expect(readStoredMonitorView().columns).toBe(4);
});
