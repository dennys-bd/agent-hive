import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { DONE, stubBenchmarkFetch } from './benchmark-fixtures';
import { CLEAN, Head, LEFT, more, PATCH } from './experiment-header-fixtures';

// One test per file: a Radix menu left behind by one test keeps the next one's trigger from opening (as in every ExperimentHeader.* file)
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } })); // the cleanup's own toast, kept out of the page

beforeEach(() => setLanguage('pt'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('arquivar with leftovers asks first: limpar e arquivar cleans then archives (#1110)', async () => {
  const user = userEvent.setup();
  const calls = stubBenchmarkFetch(undefined, [], { leftovers: LEFT });
  render(<Head experiment={DONE} />);
  await more(user);
  await user.click(await screen.findByRole('menuitem', { name: 'arquivar' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('2 execuções ainda têm atividades.');
  await user.click(within(dialog).getByRole('button', { name: 'limpar e arquivar' }));
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: CLEAN }, { method: 'PATCH', path: PATCH, body: { archived: true } }]));
});
