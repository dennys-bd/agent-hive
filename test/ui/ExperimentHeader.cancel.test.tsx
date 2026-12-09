import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { RUNNING, stubBenchmarkFetch } from './benchmark-fixtures';
import { Head, more } from './experiment-header-fixtures';

const CANCEL = `/benchmark/experiments/${RUNNING.id}/cancel`;

beforeEach(() => setLanguage('pt'));
afterEach(() => vi.unstubAllGlobals());

// One test per file: a Radix menu left behind by one test keeps the next one's trigger from opening (as in every ExperimentHeader.* file)
test('confirming the red confirmation posts /cancel and closes it (#1122)', async () => {
  const user = userEvent.setup();
  const calls = stubBenchmarkFetch();
  render(<Head experiment={RUNNING} />);
  await more(user);
  await user.click(await screen.findByRole('menuitem', { name: 'cancelar experimento' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Cancelar experimento' });
  expect(dialog).toHaveTextContent(RUNNING.name);
  expect(dialog).toHaveTextContent('as runs vivas param e ele nunca mais roda. As rodadas que terminaram mantêm seus resultados e continuam no relatório.');
  const confirm = within(dialog).getByRole('button', { name: 'cancelar experimento' });
  expect(confirm).toHaveClass('bg-destructive');
  await user.click(confirm);
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', path: CANCEL }]));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
});

