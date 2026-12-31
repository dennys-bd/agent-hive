import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MainDock } from '@/components/MainDock';
import type { HeaderShell } from '@/hooks/use-header-shell';
import { setLanguage } from '@/i18n';
import * as models from '@/lib/editor-models';
import { resetMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { setSearchPane, takeSearchFocus } from '@/lib/search-query';
import { resetViewState } from '@/lib/view-state';
import { resetMonacoFakes } from './monaco-fake';
import { MONITOR_WORK } from './monitor-fixtures.js';
import { FakeWebSocket, resetFakes } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);
// With no grid, a test writes the panels in view by hand
vi.mock('@/components/monitor/MonitorGrid', () => ({ MonitorGrid: () => null }));

// The monitor's right sidebar wired in the dock (#968)
const TREE = { root: '/w/1', files: ['notes.txt'], marks: {}, folders: [], ignored: { files: [], folders: [] } };
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const fetchMock = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
  if (init?.method !== undefined) return json({ ok: true });
  if (input.endsWith('/tree')) return json(TREE);
  if (input.includes('/search?')) return new Response('{"done":true,"total":0,"files":0,"capped":false,"repos":[]}\n', { status: 200 });
  if (input.includes('/file?')) return json({ path: 'notes.txt', text: 'a note\n', version: 'v1' });
  return json(input === '/workspaces/branches' ? [] : { ok: true });
});

beforeEach(() => {
  setLanguage('pt');
  resetViewState();
  resetFakes();
  takeSearchFocus();
  setSearchPane({ query: { q: '', isCaseSensitive: false, isWholeWord: false, isRegex: false }, isReplaceOpen: false });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => {
  resetMonitorFocus();
  models.closeExcept(new Set());
  resetMonacoFakes();
  vi.unstubAllGlobals();
});

const Panes = ({ shell }: { shell: HeaderShell }) => (
  <header>{(['files', 'search', 'details'] as const).map((pane) => <button key={pane} type="button" onClick={() => shell.panes.pick(pane)}>{`pane ${pane}`}</button>)}</header>
);
// The monitor shown, #1 focused
function drawMonitor(): void {
  const { tasks, workers, workspaces, activities, activityRecords } = MONITOR_WORK;
  render(
    <MainDock
      fileLinks={false} fontFamily="ui-monospace, monospace" workspaces={workspaces} tasks={tasks} workers={workers} terminals={[]} liveActivities={activities} activityRecords={activityRecords}
      onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={(shell) => <Panes shell={shell} />}
    >
      <main>fluxo</main>
    </MainDock>,
  );
  fireEvent.keyDown(window, { key: '3', code: 'Digit3', ctrlKey: true });
  act(() => setPanelsInView(['I1', 'I2']));
}
const keyWith = (letter: string, altKey = false): void => { fireEvent.keyDown(window, { key: letter, code: `Key${letter}`, ctrlKey: true, shiftKey: true, altKey }); };
const pick = (pane: string): void => { fireEvent.click(screen.getByRole('button', { name: `pane ${pane}` })); };
const railButton = (name: string): HTMLElement => within(screen.getByRole('navigation', { name: 'views' })).getByRole('button', { name });
const queryField = (): Promise<HTMLElement> => screen.findByRole('textbox', { name: 'buscar nos arquivos' });

test('a click on a file of the focused panel shows it in the activities view, as a tab of that activity (#968)', async () => {
  drawMonitor();
  keyWith('B', true); // toggleRight off macOS
  fireEvent.click(await screen.findByRole('button', { name: 'notes.txt' }));
  expect(railButton('atividades')).toHaveAttribute('aria-current', 'page');
  expect(await screen.findByRole('tab', { name: 'notes.txt' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('region', { name: '#1 Task 1 · notes.txt' })).toBeInTheDocument();
});

test('Ctrl+Shift+F opens busca with the field focused, Ctrl+Shift+H with the replace field too (#968)', async () => {
  drawMonitor();
  keyWith('F');
  const field = await queryField();
  await waitFor(() => expect(field).toHaveFocus());
  expect(screen.queryByRole('textbox', { name: 'substituir por' })).not.toBeInTheDocument();
  act(() => field.blur());
  keyWith('H');
  expect(await screen.findByRole('textbox', { name: 'substituir por' })).toBeInTheDocument();
  await waitFor(() => expect(field).toHaveFocus());
  expect(railButton('monitor')).toHaveAttribute('aria-current', 'page');
});

test('the header\'s busca icon opens it with the field focused, and detalhes shows the panel\'s summary (#968)', async () => {
  drawMonitor();
  pick('search');
  const field = await queryField();
  await waitFor(() => expect(field).toHaveFocus());
  pick('details');
  expect(screen.getByRole('button', { name: /^abrir em atividades/ })).toBeInTheDocument();
});

test('with the side open Ctrl+Shift+Enter opens the activity too (#968)', () => {
  drawMonitor();
  pick('details');
  fireEvent.keyDown(window, { key: 'Enter', code: 'Enter', ctrlKey: true, shiftKey: true });
  expect(railButton('atividades')).toHaveAttribute('aria-current', 'page');
});
