import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { DONE, stubBenchmarkFetch } from './benchmark-fixtures';
import { Head, more } from './experiment-header-fixtures';

// One test per file: a Radix menu left behind by one test keeps the next one's trigger from opening (as in every ExperimentHeader.* file)
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } })); // the cleanup's own toast, kept out of the page

beforeEach(() => setLanguage('pt'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('limpar is disabled with nada para limpar when no finished run holds an activity (#1110)', async () => {
  const user = userEvent.setup();
  stubBenchmarkFetch();
  render(<Head experiment={DONE} />);
  await more(user);
  expect(await screen.findByText('nada para limpar')).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: /^limpar/ })).toHaveAttribute('aria-disabled', 'true');
});
