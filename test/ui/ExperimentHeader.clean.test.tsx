import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { toast } from '@/lib/toast';
import { DONE, stubBenchmarkFetch } from './benchmark-fixtures';
import { CLEAN, Head, LEFT, more } from './experiment-header-fixtures';

// One test per file: a Radix menu left behind by one test keeps the next one's trigger from opening (as in every ExperimentHeader.* file)
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

beforeEach(() => setLanguage('pt'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('limpar posts the cleanup and toasts the cleaned runs and the ones skipped in progress (#1110)', async () => {
  const user = userEvent.setup();
  const calls = stubBenchmarkFetch(undefined, [], { leftovers: LEFT, answer: { cleaned: ['aaaa1', 'bbbb1'], skipped: ['cccc1'], failed: [] } });
  render(<Head experiment={DONE} />);
  await more(user);
  const item = await screen.findByRole('menuitem', { name: 'limpar' });
  await waitFor(() => expect(item).not.toHaveAttribute('aria-disabled'));
  await user.click(item);
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: CLEAN }]));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('2 execuções limpas', { description: 'ignoradas (em andamento): cccc1' }));
});
