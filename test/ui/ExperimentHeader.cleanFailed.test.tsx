import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { toast } from '@/lib/toast';
import { DONE, stubBenchmarkFetch } from './benchmark-fixtures';
import { Head, LEFT, more } from './experiment-header-fixtures';

// One test per file: a Radix menu left behind by one test keeps the next one's trigger from opening (as in every ExperimentHeader.* file)
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

beforeEach(() => setLanguage('pt'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('a cleanup that left something toasts an error naming each run once and hive.log (#1110)', async () => {
  const user = userEvent.setup();
  const answer = { cleaned: [], skipped: [], failed: [{ token: 'aaaa1', task: 'local:1', code: 'delete' as const }, { token: 'aaaa1', task: 'local:2', code: 'delete' as const }] };
  stubBenchmarkFetch(undefined, [], { leftovers: LEFT, answer });
  render(<Head experiment={DONE} />);
  await more(user);
  const item = await screen.findByRole('menuitem', { name: 'limpar' });
  await waitFor(() => expect(item).not.toHaveAttribute('aria-disabled'));
  await user.click(item);
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('0 execuções limpas', { description: 'sobraram: aaaa1 · veja o hive.log' }));
});
