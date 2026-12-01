import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useRunHive } from '@/components/benchmark/run-mode/run-hive';
import { ViewRail } from '@/components/ViewRail';
import { setLanguage } from '@/i18n';
import { readOpenReport, resetReport } from '@/lib/report-store';
import { RUN } from './run-hive-fixtures';

vi.mock('@/components/benchmark/run-mode/run-hive', () => ({ useRunHive: vi.fn(() => undefined) }));

const rail = (): HTMLElement => screen.getByRole('navigation', { name: 'views' });

beforeEach(() => setLanguage('en'));
afterEach(() => {
  resetReport();
  vi.mocked(useRunHive).mockReturnValue(undefined);
});

test('the rail\'s report a problem opens the dialog blank (#736)', async () => {
  const user = userEvent.setup();
  render(<ViewRail center="activities" onView={vi.fn()} hasWaiting={false} />);
  const report = within(rail()).getByRole('button', { name: 'report a problem' });
  expect(report).toHaveAttribute('title', 'report a problem');
  await user.click(report);
  expect(readOpenReport()).toEqual({ key: expect.any(Number) });
});

test('a run\'s Hive hides it, as it hides the shortcut map and Settings (#736)', () => {
  vi.mocked(useRunHive).mockReturnValue(RUN);
  render(<ViewRail center="activities" onView={vi.fn()} hasWaiting={false} onOpenShortcuts={vi.fn()} onOpenSettings={vi.fn()} />);
  expect(within(rail()).queryByRole('button', { name: 'report a problem' })).not.toBeInTheDocument();
});
