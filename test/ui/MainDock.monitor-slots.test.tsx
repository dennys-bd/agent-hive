import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MainDock } from '@/components/MainDock';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { setLanguage } from '@/i18n';
import { resetViewState } from '@/lib/view-state';
import { FakeWebSocket, resetFakes } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
// The grid draws no panel until #965: a stand-in that says what its slot got
vi.mock('@/components/monitor/MonitorGrid', () => ({
  MonitorGrid: ({ isShown, workers, fontFamily, fileLinks, showTask }: MonitorSlotProps) =>
    (isShown ? <button type="button" onClick={() => showTask('board:I7')}>{`${workers.length} ${fontFamily} ${fileLinks}`}</button> : null),
}));

beforeEach(() => {
  setLanguage('pt');
  resetViewState();
  resetFakes();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })));
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => vi.unstubAllGlobals());

test('the monitor\'s slots get what a panel needs, and a task shown from one opens the flow on it (#964)', () => {
  const showTask = vi.fn();
  render(
    <MainDock
      fileLinks fontFamily="Menlo" workspaces={['hive']} tasks={[]} workers={[{ id: 'w1', status: 'empty' }]} terminals={[]} showTask={showTask}
      onSelect={vi.fn()} detail={() => <p>detalhes</p>} automation={() => <p>automação</p>} header={() => <header />}
    >
      <main>fluxo</main>
    </MainDock>,
  );
  fireEvent.keyDown(window, { key: '3', code: 'Digit3', ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: '1 Menlo true' }));
  expect(showTask).toHaveBeenCalledWith('board:I7');
  expect(within(screen.getByRole('navigation', { name: 'views' })).getByRole('button', { name: 'tarefas' })).toHaveAttribute('aria-current', 'page');
});
