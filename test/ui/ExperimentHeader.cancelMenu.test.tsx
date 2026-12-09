import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { DONE, DRAFT, RUNNING, stubBenchmarkFetch } from './benchmark-fixtures';
import { Head, more } from './experiment-header-fixtures';

beforeEach(() => setLanguage('pt'));
afterEach(() => vi.unstubAllGlobals());

// One test per file: a Radix menu left behind by one test keeps the next one's trigger from opening (as in every ExperimentHeader.* file)
test('the ⋯ menu offers cancelar experimento, in the destructive colour, while running and while sleeping only (#1122)', async () => {
  const user = userEvent.setup();
  stubBenchmarkFetch();
  const { rerender } = render(<Head experiment={RUNNING} />);
  await more(user);
  await screen.findByRole('menuitem', { name: 'excluir experimento' });
  expect(screen.getByRole('menuitem', { name: 'cancelar experimento' })).toHaveClass('text-destructive');
  rerender(<Head experiment={{ ...RUNNING, status: 'sleeping' }} />);
  expect(screen.getByRole('menuitem', { name: 'cancelar experimento' })).toHaveClass('text-destructive');
  for (const experiment of [DRAFT, DONE, { ...DONE, status: 'cancelled' as const }]) {
    rerender(<Head experiment={experiment} />);
    expect(screen.getByRole('menuitem', { name: 'excluir experimento' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'cancelar experimento' }), experiment.status).not.toBeInTheDocument();
  }
});
