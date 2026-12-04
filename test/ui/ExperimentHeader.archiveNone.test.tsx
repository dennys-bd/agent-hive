import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { ARCHIVED, DONE, stubBenchmarkFetch } from './benchmark-fixtures';
import { Head, more, PATCH } from './experiment-header-fixtures';

// One test per file: a Radix menu left behind by one test keeps the next one's trigger from opening (as in every ExperimentHeader.* file)
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } })); // the cleanup's own toast, kept out of the page

beforeEach(() => setLanguage('pt'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('arquivar without leftovers archives at once, and desarquivar never asks (#1110)', async () => {
  const user = userEvent.setup();
  const calls = stubBenchmarkFetch();
  const { rerender } = render(<Head experiment={DONE} />);
  await more(user);
  await user.click(await screen.findByRole('menuitem', { name: 'arquivar' }));
  await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', path: PATCH, body: { archived: true } }]));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  rerender(<Head experiment={ARCHIVED} />);
  await more(user);
  await user.click(await screen.findByRole('menuitem', { name: 'desarquivar' }));
  await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PATCH', path: `/benchmark/experiments/${ARCHIVED.id}`, body: { archived: false } }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});
