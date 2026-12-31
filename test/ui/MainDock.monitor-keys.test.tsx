import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { MainDock } from '@/components/MainDock';
import { setLanguage } from '@/i18n';
import { readMonitorFocus, resetMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';
import { resetViewState } from '@/lib/view-state';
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

const draw = () => render(
  <MainDock
    fileLinks={false} fontFamily="ui-monospace, monospace" workspaces={['hive']} tasks={[]} workers={[]} terminals={[]}
    onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={() => <header />}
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
