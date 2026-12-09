import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { RUNNING } from './benchmark-fixtures';
import { Head, more } from './experiment-header-fixtures';
import { json } from './plugins-fixtures';

beforeEach(() => setLanguage('pt'));
afterEach(() => vi.unstubAllGlobals());

// One test per file: a Radix menu left behind by one test keeps the next one's trigger from opening (as in every ExperimentHeader.* file)
test("a refused cancel shows the refusal's own line in the dialog, which stays open; the server's words never show (#1122)", async () => {
  const user = userEvent.setup();
  vi.stubGlobal('fetch', vi.fn(async (_path: string, init?: RequestInit) =>
    (init?.method === 'POST' ? json({ error: 'status', message: 'the raw words' }, 409) : json({ runs: [] }))));
  render(<Head experiment={RUNNING} />);
  await more(user);
  await user.click(await screen.findByRole('menuitem', { name: 'cancelar experimento' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Cancelar experimento' });
  await user.click(within(dialog).getByRole('button', { name: 'cancelar experimento' }));
  expect(await within(dialog).findByText('o estado do experimento não permite mais isso')).toBeInTheDocument();
  expect(dialog).not.toHaveTextContent('the raw words');
  expect(screen.getByRole('alertdialog', { name: 'Cancelar experimento' })).toBeInTheDocument();
});
