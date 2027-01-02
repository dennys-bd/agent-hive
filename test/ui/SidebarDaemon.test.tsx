import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { DaemonAside, SidebarDaemon } from '@/components/monitor/SidebarDaemon';
import { setLanguage } from '@/i18n';
import type { SourceRow } from '@/lib/monitor-health';
import { healthOf, NOW } from './health-fixtures.js';

beforeEach(() => setLanguage('pt'));

const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const ROWS: SourceRow[] = [
  { name: 'hive roadmap', type: 'github', polledAt: ago(40_000), isLate: false },
  { name: 'SITE', type: 'jira', polledAt: ago(7 * 60_000), error: 'no login', isLate: true },
  { name: 'hive', type: 'local', isLate: false },
];

test('the daemon\'s figures, then one row per source, the label on the first alone (#984)', () => {
  const { container } = render(<SidebarDaemon health={healthOf()} rows={ROWS} now={NOW} />);
  expect([...container.querySelectorAll('[data-health-row]')].map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
    ['event loop', '4 ms', 'p99 11 ms'], ['rss', '186 MB', 'ligado há 2d6h'],
    ['sync', 'hive roadmap github', 'há 40 s'], ['', 'SITE jira', 'há 7 min · atrasado'], ['', 'hive local', 'agora'],
  ]);
});

test('a late sync is in the waiting colour, with its error as the tooltip, and the title says it (#984)', () => {
  render(<><DaemonAside health={healthOf()} rows={ROWS} /><SidebarDaemon health={healthOf()} rows={ROWS} now={NOW} /></>);
  expect(screen.getByText('há 7 min · atrasado')).toHaveClass('text-waiting');
  expect(screen.getByText('há 40 s')).not.toHaveClass('text-waiting');
  expect(screen.getByText('SITE').closest('[data-health-row]')).toHaveAttribute('title', 'no login');
  expect(screen.getByText('sync atrasado')).toHaveClass('text-waiting');
  expect(screen.getByText('48213')).toHaveClass('font-mono');
});

test('with no late sync the title says the pid alone; with nothing read, nothing, and the figures are dashes (#984)', () => {
  const { container, rerender } = render(<DaemonAside health={healthOf()} rows={[ROWS[0]]} />);
  expect(container).toHaveTextContent(/^pid 48213$/);
  rerender(<DaemonAside rows={[]} />);
  expect(container).toBeEmptyDOMElement();
  rerender(<SidebarDaemon rows={[]} now={NOW} />);
  expect(screen.getAllByText('—')).toHaveLength(4);
});
