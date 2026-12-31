import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MonitorBar } from '@/components/monitor/MonitorBar';
import { setLanguage } from '@/i18n';
import type { PinnedCounts } from '@/lib/monitor-grid';
import type { OrganizeBarProps } from '@/components/monitor/Organize';
import { readIsOrganizing, readMonitorView, readStoredMonitorView, startOrganizing, updateMonitorView, withLayout } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';

// The monitor's bar in the header (#965): what is pinned, and which panels show
beforeEach(() => setLanguage('pt'));
afterEach(() => { setShortcuts({}); vi.restoreAllMocks(); });

const bar = (counts: Partial<PinnedCounts> = {}, organize: Partial<OrganizeBarProps> = {}) =>
  <MonitorBar counts={{ pinned: 0, below: 0, waiting: 0, approval: 0, ...counts }} columns={3} listed={[]} {...organize} />;
const count = (n: number): HTMLElement => screen.getByRole('button', { name: String(n) });

test('the summary joins the counts that are not zero, in both languages (#965)', () => {
  const { rerender } = render(bar());
  expect(screen.getByText('nenhuma atividade fixada')).toBeInTheDocument();
  rerender(bar({ pinned: 1 }));
  expect(screen.getByText('1 fixada')).toBeInTheDocument();
  rerender(bar({ pinned: 7, below: 1, waiting: 2, approval: 1 }));
  expect(screen.getByText('7 fixadas · 1 abaixo · 2 esperando você · 1 em review')).toBeInTheDocument();
  setLanguage('en');
  rerender(bar({ pinned: 7, below: 1, waiting: 2, approval: 1 }));
  expect(screen.getByText('7 pinned · 1 below · 2 waiting for you · 1 in review')).toBeInTheDocument();
  rerender(bar({ pinned: 1 }));
  expect(screen.getByText('1 pinned')).toBeInTheDocument();
  rerender(bar());
  expect(screen.getByText('no pinned activity')).toBeInTheDocument();
});

test('the filter is a group of three, the current one pressed, and a click changes it (#965)', async () => {
  const user = userEvent.setup();
  render(bar());
  const group = within(screen.getByRole('group', { name: 'mostrar' }));
  const pressed = (): (string | null)[] => group.getAllByRole('button').map((button) => button.getAttribute('aria-pressed'));
  expect(group.getAllByRole('button').map((button) => button.textContent)).toEqual(['fixadas', 'todas ativas', 'precisam de você']); // unbound off macOS: no key
  expect(pressed()).toEqual(['true', 'false', 'false']);
  await user.click(group.getByRole('button', { name: 'precisam de você' }));
  expect(readMonitorView().filter).toBe('needsYou');
  expect(pressed()).toEqual(['false', 'false', 'true']);
});

test('each filter shows its key as bound now, and none while it is off (#965)', () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  setShortcuts({ monitorActive: 'CmdOrCtrl+Shift+Y', monitorNeedsYou: null });
  render(bar());
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['fixadas⌥1', 'todas ativas⌘⇧Y', 'precisam de você', 'organizar⌘⇧O']);
  expect(screen.getByRole('button', { name: 'fixadas' })).toBeInTheDocument(); // the key is no part of the name
});

test('organizar swaps the bar for the mode\'s own, and concluir swaps it back, with no pin too (#967)', async () => {
  const user = userEvent.setup();
  render(bar());
  await user.click(screen.getByRole('button', { name: 'organizar' }));
  expect(readIsOrganizing()).toBe(true);
  expect(screen.getByText('arraste ou use as setas para mover · escolha o tamanho em cada painel')).toBeInTheDocument();
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['2', '3', '4', 'restaurar', 'concluir']);
  expect(screen.queryByText('nenhuma atividade fixada')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'restaurar' })).toHaveAttribute('title', 'volta ao tamanho e à ordem padrão');
  await user.click(screen.getByRole('button', { name: 'concluir' }));
  expect(readIsOrganizing()).toBe(false);
  expect(screen.getByRole('group', { name: 'mostrar' })).toBeInTheDocument();
});

test('colunas: the count drawn is pressed; one that does not fit says why and changes nothing; before the first measure none is off (#967)', async () => {
  const user = userEvent.setup();
  startOrganizing();
  const { rerender } = render(bar({}, { fitting: 3 }));
  expect(screen.getByRole('group', { name: 'colunas' })).toBeInTheDocument();
  expect([2, 3, 4].map((n) => count(n).getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
  expect([2, 3, 4].map((n) => count(n).getAttribute('aria-disabled'))).toEqual(['false', 'false', 'true']);
  expect(count(4)).toHaveAccessibleDescription('não cabe: cada painel precisa de 300px');
  await user.click(count(4));
  expect(readMonitorView().columns).toBe(3);
  await user.click(count(2));
  expect(readMonitorView().columns).toBe(2);
  rerender(bar({}, { fitting: undefined }));
  expect(count(4)).toHaveAttribute('aria-disabled', 'false');
});

test('with 4 stored and room for 3, concluir keeps 4 unless a count was picked, the pressed one included (#967)', async () => {
  const user = userEvent.setup();
  updateMonitorView((view) => withLayout(view, [], 4));
  startOrganizing();
  render(bar({}, { fitting: 3 }));
  await user.click(screen.getByRole('button', { name: 'concluir' }));
  expect(readStoredMonitorView().columns).toBe(4);
  await user.click(screen.getByRole('button', { name: 'organizar' }));
  await user.click(count(3));
  await user.click(screen.getByRole('button', { name: 'concluir' }));
  expect(readStoredMonitorView().columns).toBe(3);
});
