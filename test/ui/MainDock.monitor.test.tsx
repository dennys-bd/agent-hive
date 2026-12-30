import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HeaderSlotProvider, useHeaderSlotRef } from '@/components/HeaderSlot';
import { MainDock } from '@/components/MainDock';
import type { HeaderShell } from '@/hooks/use-header-shell';
import { setLanguage } from '@/i18n';
import { readMonitorFocus, resetMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { resetViewState } from '@/lib/view-state';
import { MONITOR_WORK } from './monitor-fixtures.js';
import { FakeWebSocket, resetFakes } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));

// The header as the Dashboard's: its centre registers the slot the monitor's bar portals into; the shell's right panes as buttons
function SlotHeader({ shell }: { shell: HeaderShell }) {
  const register = useHeaderSlotRef();
  return (
    <header>
      <div ref={register} data-testid="head" />
      {(['files', 'search', 'details', 'variables'] as const).map((pane) => <button key={pane} type="button" disabled={!shell.panes.enabled[pane]}>{`pane ${pane}`}</button>)}
    </header>
  );
}

function Window(work: Partial<ComponentProps<typeof MainDock>>) {
  return (
    <HeaderSlotProvider>
      <MainDock
        fileLinks={false} fontFamily="ui-monospace, monospace" workspaces={['hive']} tasks={[]} workers={[]} terminals={[]}
        onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={(shell) => <SlotHeader shell={shell} />} {...work}
      >
        <main>fluxo</main>
      </MainDock>
    </HeaderSlotProvider>
  );
}

const key = (digit: string): void => { fireEvent.keyDown(window, { key: digit, code: `Digit${digit}`, ctrlKey: true }); };
const head = (): HTMLElement => screen.getByTestId('head');
const railButton = (name: string): HTMLElement => within(screen.getByRole('navigation', { name: 'views' })).getByRole('button', { name });
// A closed side keeps its bodies mounted, collapsed at opacity 0: toBeVisible tells an open one
const side = (name: 'left' | 'right'): HTMLElement => document.querySelector<HTMLElement>(`[data-dock="${name}"]`)!;
const region = (name: 'left' | 'right'): HTMLElement => within(side(name)).getByRole('region', { name: 'Monitor' });

beforeEach(() => {
  setLanguage('pt');
  localStorage.clear();
  resetViewState();
  resetFakes();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })));
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => { resetMonitorFocus(); vi.unstubAllGlobals(); });

test('Ctrl+3 and the rail\'s button show the monitor: its title in the header, the empty state in the centre, both sides closed; another view takes both away (#963)', () => {
  render(<Window />);
  expect(screen.queryByText('Nenhuma atividade fixada')).not.toBeInTheDocument();
  key('3');
  expect(railButton('monitor')).toHaveAttribute('aria-current', 'page');
  expect(within(head()).getByText('monitor')).toBeInTheDocument();
  expect(screen.getByText('Nenhuma atividade fixada')).toBeInTheDocument();
  expect(region('left')).not.toBeVisible();
  expect(region('right')).not.toBeVisible();
  expect(screen.getByRole('main', { hidden: true })).not.toBeVisible(); // the flow is not the center
  key('2');
  expect(head()).toBeEmptyDOMElement();
  expect(screen.queryByText('Nenhuma atividade fixada')).not.toBeInTheDocument();
  fireEvent.click(railButton('monitor'));
  expect(within(head()).getByText('monitor')).toBeInTheDocument();
});

test('in the monitor every pane is off, and panel-right opens an empty right column, never the task details (#963)', () => {
  render(<Window />);
  key('3');
  for (const pane of ['files', 'search', 'details', 'variables']) expect(screen.getByRole('button', { name: `pane ${pane}` })).toBeDisabled();
  fireEvent.keyDown(document.body, { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true, altKey: true }); // toggleRight off macOS
  expect(region('right')).toBeVisible();
  expect(region('right')).toBeEmptyDOMElement();
  expect(screen.queryByText('detalhes')).not.toBeInTheDocument();
});

test('panel-left opens the monitor\'s own sidebar on atividades, every activity under its workspace (#969)', () => {
  const { tasks, workers, workspaces, activities, activityRecords } = MONITOR_WORK;
  render(<Window tasks={tasks} workers={workers} workspaces={workspaces} liveActivities={activities} activityRecords={activityRecords} />);
  key('3');
  fireEvent.keyDown(document.body, { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true }); // toggleLeft off macOS
  expect(region('left')).toBeVisible();
  const sidebar = within(region('left'));
  expect(sidebar.getByRole('button', { name: 'seção atividades · 5' })).toHaveAttribute('aria-expanded', 'true');
  expect(within(sidebar.getByRole('region', { name: 'hive' })).getAllByRole('switch')).toHaveLength(3);
  expect(within(sidebar.getByRole('region', { name: 'site' })).getAllByRole('switch')).toHaveLength(2);
});

// ⌃3 on macOS; true when the key went on to the page
const third = (target: Element | Window = window): boolean => fireEvent.keyDown(target, { key: '3', code: 'Digit3', altKey: true });

test('with the monitor shown Alt+3 focuses the third panel in view, and a position with no panel changes nothing (#963)', () => {
  render(<Window />);
  setPanelsInView(['A', 'B', 'C']);
  key('3');
  expect(third()).toBe(false);
  expect(readMonitorFocus().focused).toBe('C');
  fireEvent.keyDown(window, { key: '9', code: 'Digit9', altKey: true });
  expect(readMonitorFocus().focused).toBe('C');
});

test('Alt+3 does nothing with another view shown, inside a dialog or with Settings open (#963)', () => {
  render(<Window />);
  setPanelsInView(['A', 'B', 'C']);
  third();
  expect(readMonitorFocus().focused).toBe('A');
  key('3');
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  expect(third(dialog)).toBe(true);
  dialog.remove();
  const settings = document.body.appendChild(document.createElement('div'));
  settings.setAttribute('data-settings-page', '');
  expect(third()).toBe(true);
  settings.remove();
  expect(readMonitorFocus().focused).toBe('A');
  third();
  expect(readMonitorFocus().focused).toBe('C'); // the same key, with nothing in its way
});
