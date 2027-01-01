import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { State } from '../../src/types.js';
import { MainDock } from '@/components/MainDock';
import { setLanguage } from '@/i18n';
import { resetMonitorFocus } from '@/lib/monitor-focus';
import { readMonitorView } from '@/lib/monitor-view';
import { resetViewState } from '@/lib/view-state';
import { awaitingState } from './approval-state';
import { healthOf } from './health-fixtures.js';
import { FakeWebSocket, resetFakes } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@/components/monitor/MonitorGrid', () => ({ MonitorGrid: () => null }));

// The sidebar's two sections wired in the dock (#984)
// No history: the fixture's times are fixed, and the page reads them against the real clock
const ANSWERS: Record<string, unknown> = { '/health': healthOf({ history: { memory: [] } }), '/workspaces/branches': [] };
const fetchMock = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(ANSWERS[String(input)] ?? { ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
// The monitor's own column: the left side keeps the other views' panels mounted, with sections of their own
const left = (): HTMLElement => within(document.querySelector<HTMLElement>('[data-dock="left"]')!).getByRole('region', { name: 'Monitor' });
const toggleLeft = (): void => { fireEvent.keyDown(document.body, { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true }); }; // off macOS

beforeEach(() => {
  setLanguage('pt');
  resetViewState();
  resetFakes();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => { resetMonitorFocus(); vi.unstubAllGlobals(); });

function draw(): void {
  const waiting = awaitingState({ onApprove: [] });
  const state: State = { ...waiting, syncs: { roadmap: { polledAt: new Date(Date.now() - 3_600_000).toISOString(), error: 'no login' } } };
  render(
    <MainDock
      fileLinks={false} fontFamily="ui-monospace, monospace" workspaces={['hive']} tasks={[]} workers={[]} terminals={[]} search={{ state }}
      onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={() => <header />}
    >
      <main>fluxo</main>
    </MainDock>,
  );
  fireEvent.keyDown(window, { key: '3', code: 'Digit3', ctrlKey: true });
}

test('the sidebar open in the monitor shows daemon above atividades, with the state\'s syncs and the daemon\'s pid (#984)', async () => {
  draw();
  toggleLeft();
  expect(await within(left()).findByText('48213')).toBeInTheDocument();
  expect(within(left()).getByText('roadmap').closest('[data-health-row]')).toHaveAttribute('title', 'no login');
  const sections = [...left().querySelectorAll<HTMLElement>('[data-section]')].map((section) => section.dataset.section);
  expect(sections).toEqual(['daemon', 'activities']);
  fireEvent.click(screen.getByRole('button', { name: 'seção daemon' }));
  expect(readMonitorView().sections.daemon.isOpen).toBe(false);
  expect(within(left()).getByText('48213')).toBeVisible(); // the title's side stays
  expect(within(left()).getByText('sync atrasado')).toBeVisible();
  toggleLeft();
  expect(left()).toBeEmptyDOMElement();
});
