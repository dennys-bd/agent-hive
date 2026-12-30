import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { setLanguage } from '@/i18n';
import type { SettingsView } from '@/lib/settings-sections';
import { initialState } from '../../src/orchestrator';
import type { State } from '../../src/types';
import { SETTINGS_INFO } from './settings-info';

// #1392: the link of the delete confirm lands on the source's kept-out card, with Settings closed or already open
const STATE: State = { ...initialState(0), keptOut: { board: [{ itemId: 'board:I1', id: '1' }] } };
const VIEW: SettingsView = { section: 'flow', source: 'board', keptOut: true };
const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
const card = (): HTMLElement => screen.getByRole('region', { name: 'tarefas mantidas fora' });
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

test('Settings opened on the view lands on the card', async () => {
  render(<Settings info={SETTINGS_INFO} state={STATE} view={VIEW} onSaved={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('board');
  await waitFor(() => expect(card()).toHaveClass('setting-highlight'));
});

test('already open elsewhere, another view moves it to the card; letting a task back in leaves the draft as it was', async () => {
  const user = userEvent.setup();
  const page = (view: SettingsView) => <Settings info={SETTINGS_INFO} state={STATE} view={view} onSaved={vi.fn()} onCancel={vi.fn()} />;
  const { rerender } = render(page({ section: 'app' }));
  rerender(page(VIEW));
  await waitFor(() => expect(card()).toHaveClass('setting-highlight'));
  await user.click(screen.getByRole('button', { name: 'deixar #1 voltar' }));
  expect(fetchMock).toHaveBeenCalledWith('/sources/board/kept-out/board%3AI1', expect.objectContaining({ method: 'DELETE' }));
  expect(screen.getByRole('button', { name: 'salvar' })).toBeDisabled(); // nothing changed in the draft
});
