import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { MainDock } from '@/components/MainDock';
import { setLanguage } from '@/i18n';
import { readMonitorFocus, resetMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';
import { resetViewState } from '@/lib/view-state';
import { MONITOR_WORK } from './monitor-fixtures.js';
import { FakeWebSocket, resetFakes } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
// The keys are the dock's: with no grid, a test writes the panels in view by hand
vi.mock('@/components/monitor/MonitorGrid', () => ({ MonitorGrid: () => null }));

beforeEach(() => {
  setLanguage('pt');
  resetViewState();
  resetFakes();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })));
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => { resetMonitorFocus(); setShortcuts({}); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const draw = (props: Partial<ComponentProps<typeof MainDock>> = {}) => render(
  <MainDock
    fileLinks={false} fontFamily="ui-monospace, monospace" workspaces={['hive']} tasks={[]} workers={[]} terminals={[]}
    onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={() => <header />} {...props}
  >
    <main>fluxo</main>
  </MainDock>,
);
const onMac = (): void => { vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel'); };
// CmdOrCtrl+3: Cmd on macOS, Ctrl elsewhere
const showMonitor = (isMac = false): void => { fireEvent.keyDown(window, { key: '3', code: 'Digit3', metaKey: isMac, ctrlKey: !isMac }); };
// Alt and a digit; true when the key went on to the page
const alt = (digit: number, target: Element | Window = window): boolean => fireEvent.keyDown(target, { key: String(digit), code: `Digit${digit}`, altKey: true });
function place(tag: 'div' | 'textarea', attribute: string, value: string): HTMLElement {
  const element = document.body.appendChild(document.createElement(tag));
  element.setAttribute(attribute, value);
  onTestFinished(() => element.remove());
  return element;
}

test('with the monitor shown Alt+3 focuses the third panel in view, and a position with no panel changes nothing (#963)', () => {
  draw();
  act(() => setPanelsInView(['A', 'B', 'C']));
  showMonitor();
  expect(alt(3)).toBe(false);
  expect(readMonitorFocus().focused).toBe('C');
  alt(9);
  expect(readMonitorFocus().focused).toBe('C');
});

test('Alt+3 does nothing with another view shown, inside a dialog or with Settings open (#963)', () => {
  draw();
  act(() => setPanelsInView(['A', 'B', 'C']));
  alt(3);
  expect(readMonitorFocus().focused).toBe('A');
  showMonitor();
  expect(alt(3, place('div', 'role', 'dialog'))).toBe(true);
  const settings = place('div', 'data-settings-page', '');
  expect(alt(3)).toBe(true);
  expect(readMonitorFocus().focused).toBe('A');
  settings.remove();
  alt(3);
  expect(readMonitorFocus().focused).toBe('C'); // the same key, with nothing in its way
});

test('on macOS Option+1 to 3 change the filter, from a terminal\'s textarea too (#965)', () => {
  onMac();
  draw();
  showMonitor(true);
  const terminal = place('textarea', 'class', 'xterm-helper-textarea');
  expect(alt(2, terminal)).toBe(false);
  expect(readMonitorView().filter).toBe('active');
  alt(3, terminal);
  expect(readMonitorView().filter).toBe('needsYou');
  alt(1);
  expect(readMonitorView().filter).toBe('pinned');
});

test('the filters\' keys do nothing with another view shown, inside a dialog or with Settings open (#965)', () => {
  onMac();
  draw();
  alt(2);
  showMonitor(true);
  expect(alt(2, place('div', 'role', 'dialog'))).toBe(true);
  place('div', 'data-settings-page', '');
  expect(alt(2)).toBe(true);
  expect(readMonitorView().filter).toBe('pinned');
});

test('off macOS the filters have no key until one is bound, and one turned off is dead (#965)', () => {
  draw();
  showMonitor();
  alt(2);
  expect(readMonitorView().filter).toBe('pinned');
  setShortcuts({ monitorActive: 'CmdOrCtrl+Alt+Shift+2' });
  const bound = (): void => { fireEvent.keyDown(window, { key: '@', code: 'Digit2', ctrlKey: true, altKey: true, shiftKey: true }); };
  bound();
  expect(readMonitorView().filter).toBe('active');
  setShortcuts({ monitorActive: null, monitorPinned: null });
  bound();
  alt(1);
  expect(readMonitorView().filter).toBe('active');
});

// The monitor's activities in the dock (#968): #1 has the live run W-s1
function drawWork() {
  const { tasks, workers, workspaces, activities, activityRecords } = MONITOR_WORK;
  const onSelect = vi.fn();
  draw({ tasks, workers, workspaces, liveActivities: activities, activityRecords, onSelect });
  return onSelect;
}
// monitorOpenActivity off macOS; true when the key went on to the page
const openKey = (target: Element | Window = window): boolean => fireEvent.keyDown(target, { key: 'Enter', code: 'Enter', ctrlKey: true, shiftKey: true });
const railButton = (name: string): HTMLElement => within(screen.getByRole('navigation', { name: 'views' })).getByRole('button', { name });

test('Ctrl+Shift+Enter shows the focused panel\'s activity in the activities view, with the side closed, and its terminal never hears the key (#968)', () => {
  const onSelect = drawWork();
  showMonitor();
  act(() => setPanelsInView(['I1', 'I2']));
  const terminal = place('textarea', 'class', 'xterm-helper-textarea');
  const heard = vi.fn();
  terminal.addEventListener('keydown', heard);
  expect(openKey(terminal)).toBe(false);
  expect(heard).not.toHaveBeenCalled();
  expect(onSelect).toHaveBeenCalledWith({ taskId: 'I1', fromActivity: true });
  expect(railButton('atividades')).toHaveAttribute('aria-current', 'page');
});

test('Ctrl+Shift+Enter does nothing in another view, in a dialog, behind Settings or with no panel focused (#968)', () => {
  const onSelect = drawWork();
  act(() => setPanelsInView(['I1']));
  expect(openKey()).toBe(true);
  showMonitor();
  expect(openKey(place('div', 'role', 'dialog'))).toBe(true);
  const settings = place('div', 'data-settings-page', '');
  expect(openKey()).toBe(true);
  settings.remove();
  act(() => setPanelsInView([]));
  openKey();
  expect(onSelect).not.toHaveBeenCalled();
  expect(railButton('monitor')).toHaveAttribute('aria-current', 'page');
});

test('a session out in its own window comes to the front, and the monitor stays (#968)', async () => {
  const focusTab = vi.fn(async (_activity: string, _key: string) => true);
  vi.stubGlobal('hive', { focusTab, onCloseKey: () => () => undefined, onDock: () => undefined });
  const onSelect = drawWork();
  showMonitor();
  act(() => setPanelsInView(['I1']));
  openKey();
  await act(async () => undefined);
  expect(focusTab).toHaveBeenCalledExactlyOnceWith('I1', 'W-s1');
  expect(onSelect).not.toHaveBeenCalled();
  expect(railButton('monitor')).toHaveAttribute('aria-current', 'page');
});
