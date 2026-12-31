import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MonitorBar } from '@/components/monitor/MonitorBar';
import { setLanguage } from '@/i18n';
import type { PinnedCounts } from '@/lib/monitor-grid';
import { readMonitorView } from '@/lib/monitor-view';
import { setShortcuts } from '@/lib/shortcut-bindings';

// The monitor's bar in the header (#965): what is pinned, and which panels show
beforeEach(() => setLanguage('pt'));
afterEach(() => { setShortcuts({}); vi.restoreAllMocks(); });

const bar = (counts: Partial<PinnedCounts> = {}) => <MonitorBar counts={{ pinned: 0, below: 0, waiting: 0, approval: 0, ...counts }} />;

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
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['fixadas⌥1', 'todas ativas⌘⇧Y', 'precisam de você']);
  expect(screen.getByRole('button', { name: 'fixadas' })).toBeInTheDocument(); // the key is no part of the name
});
