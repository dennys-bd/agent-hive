import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { MonitorSidebar } from '@/components/monitor/MonitorSidebar';
import { setLanguage } from '@/i18n';
import { type Activity, activityKey, type TaskActivity } from '@/lib/activities';
import { readMonitorFocus, resetMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { readMonitorView } from '@/lib/monitor-view';
import { readView, resetViewState } from '@/lib/view-state';
import { MONITOR_ACTIVITIES } from './monitor-fixtures.js';

const BRANCHES = [{ name: 'hive', branch: 'main' }, { name: 'site', branch: null }];
beforeEach(() => {
  setLanguage('pt');
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input) === '/workspaces/branches' ? BRANCHES : { ok: true }), {
    status: 200, headers: { 'content-type': 'application/json' },
  })));
});
afterEach(() => { resetMonitorFocus(); vi.unstubAllGlobals(); });

const SLOT: Omit<MonitorSlotProps, 'isShown' | 'activities'> = { // #964, #966: what every slot gets
  sideTab: 'files', isSideOpen: false, isSidebarOpen: true, workers: [], fontFamily: 'ui-monospace, monospace', fileLinks: false, showTask: () => {},
  openActivity: () => {}, openRun: () => {}, ops: { holdRun: () => {}, replaceRun: () => {}, releaseRun: () => {} },
};
function show(activities: readonly Activity[] = MONITOR_ACTIVITIES): void {
  render(<MonitorSidebar isShown activities={activities} {...SLOT} />);
}
const group = (name: string): HTMLElement => screen.getByRole('region', { name });
const row = (name: RegExp): HTMLElement => screen.getByRole('button', { name });
const pin = (name: string): HTMLElement => screen.getByRole('switch', { name: `fixar ${name} no monitor` });

test('every activity is under its workspace with its status, the sleeping and the local ones too, and the title counts them (#969)', async () => {
  show();
  expect(screen.getByRole('button', { name: 'seção atividades · 5' })).toBeInTheDocument();
  const hive = within(group('hive'));
  expect(await hive.findByRole('button', { name: /^local · main/ })).toHaveAttribute('title', 'local · main · parada');
  expect(hive.getByRole('button', { name: /^#1 Task 1, trabalhando/ })).toHaveAttribute('title', '#1 Task 1 · trabalhando');
  expect(hive.getByRole('button', { name: /^#2 Task 2, dormindo/ })).toBeInTheDocument();
  expect(row(/^#1 /).querySelector('.bg-working')).toHaveAttribute('title', 'trabalhando');
  expect(row(/^#2 /).querySelector('.bg-empty')).toHaveAttribute('title', 'dormindo');
  const site = within(group('site'));
  expect(site.getByRole('button', { name: /^local, parada/ })).toBeInTheDocument(); // no branch known
  expect(site.getByRole('button', { name: /^#3 Task 3, parada/ })).toBeInTheDocument();
});

test('out of view the sidebar draws nothing, so no row doubles the activities view\'s (#969)', () => {
  render(<MonitorSidebar isShown={false} activities={MONITOR_ACTIVITIES} {...SLOT} />);
  expect(screen.getByRole('region', { name: 'Monitor' })).toBeEmptyDOMElement();
});

test('each row shows — for cpu, ram and processes (#969)', () => {
  show();
  for (const name of [/^#1 /, /^#2 /, /^#3 /]) expect(within(row(name)).getAllByText('—').map((cell) => cell.title)).toEqual(['cpu', 'ram', 'processos']);
});

test('an open PR is said beside the name, the status staying its own (#969)', () => {
  const [third] = MONITOR_ACTIVITIES.filter((a): a is TaskActivity => activityKey(a) === 'I3');
  show([{ ...third, isPrOpen: true, word: { text: 'PR aberto', className: 'text-external' } }]);
  expect(within(row(/^#3 /)).getByText('PR aberto')).toHaveClass('text-external');
  expect(row(/^#3 /)).toHaveAttribute('title', '#3 Task 3 · parada');
});

test('the pin pins and unpins the activity in the monitor\'s state, filled and with its tooltip (#969)', () => {
  show();
  expect(pin('#2 Task 2')).toHaveAttribute('aria-checked', 'false');
  expect(pin('#2 Task 2')).toHaveAttribute('title', 'fixar no monitor');
  expect(pin('#2 Task 2').querySelector('svg')).not.toHaveClass('fill-current');
  fireEvent.click(pin('#2 Task 2'));
  expect(readMonitorView().pins).toEqual([{ activity: 'I2', size: '1x1' }]);
  expect(pin('#2 Task 2')).toHaveAttribute('aria-checked', 'true');
  expect(pin('#2 Task 2')).toHaveAttribute('title', 'desafixar');
  expect(pin('#2 Task 2').querySelector('svg')).toHaveClass('fill-current');
  fireEvent.click(pin('#2 Task 2'));
  expect(readMonitorView().pins).toEqual([]);
});

test('a click on the name of an activity in view focuses its panel and marks its row; one out of view changes nothing (#969)', () => {
  show();
  act(() => setPanelsInView(['I1', 'I2']));
  expect(row(/^#1 /)).toHaveAttribute('aria-current', 'true');
  fireEvent.click(row(/^#2 /));
  expect(readMonitorFocus().focused).toBe('I2');
  expect(row(/^#2 /)).toHaveAttribute('aria-current', 'true');
  expect(row(/^#1 /)).not.toHaveAttribute('aria-current');
  fireEvent.click(row(/^#3 /));
  expect(readMonitorFocus().focused).toBe('I2');
});

test('a workspace\'s group closes and opens, and a reload keeps it closed (#969)', () => {
  show();
  const chevron = (): HTMLElement => screen.getByRole('button', { name: 'atividades de hive' });
  expect(chevron()).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(chevron());
  expect(chevron()).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: /^#1 / })).not.toBeInTheDocument();
  expect(row(/^#3 /)).toBeInTheDocument();
  const stored: unknown = JSON.parse(JSON.stringify(readView('monitor')));
  cleanup();
  resetViewState({ monitor: stored });
  show();
  expect(chevron()).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(chevron());
  expect(row(/^#1 /)).toBeInTheDocument();
});
