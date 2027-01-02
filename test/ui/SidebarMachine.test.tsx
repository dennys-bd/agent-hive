import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HealthSnapshot, WorktreesSize } from '../../src/health/types.js';
import { MachineAside, SidebarMachine } from '@/components/monitor/SidebarMachine';
import { setLanguage } from '@/i18n';
import { readMonitorFocus, resetMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { activityIdOf } from '../fixtures/work.js';
import { GB, healthOf, MB, NOW, series } from './health-fixtures.js';
import { MONITOR_ACTIVITIES } from './monitor-fixtures.js';

beforeEach(() => {
  setLanguage('pt');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200 })));
});
afterEach(() => { resetMonitorFocus(); vi.unstubAllGlobals(); });

const SIZE: WorktreesSize = { size: 18 * GB, measuredAt: NOW, unread: [], notRunning: [] };
const show = (health?: HealthSnapshot, over: { hiveRam?: number; worktrees?: WorktreesSize } = { hiveRam: 20.5 * GB, worktrees: SIZE }) =>
  render(<SidebarMachine health={health} activities={MONITOR_ACTIVITIES} now={NOW} {...over} />);
const rows = (): (string | null)[][] => [...document.querySelectorAll('[data-health-row]')].map((row) => [...row.children].map((cell) => cell.textContent));
const chart = (name: string | RegExp): HTMLElement => screen.getByRole('img', { name });
const HELD = { at: NOW, activities: [{ activityId: activityIdOf('I2'), ram: 3 * GB }, { activityId: activityIdOf('I3'), ram: 1.6 * GB }] };
const high = (over: Parameters<typeof healthOf>[0] = {}): HealthSnapshot => healthOf({ machine: { pressure: 'high', memory: { used: 27.1 * GB, total: 32 * GB }, swap: { used: 2.1 * GB, total: 4 * GB } }, ...over });
const RISING = { memory: series(30, (i) => (i < 90 ? 20.4 : 27.1) * GB), swap: series(30, (i) => i * 12 * MB) };

test('the machine at rest: every figure, its bar split and its legend, steady (#984)', () => {
  show(healthOf());
  expect(rows()).toEqual([
    ['cpu', '62%', 'média de 30 min 51%'], ['memória', 'normal', '24,3 / 32 GB'], ['swap', '0 GB', 'estável'], ['disco', '412 GB livres', 'worktrees 18 GB'],
  ]);
  expect(screen.getByTestId('memory-legend')).toHaveTextContent('Hive 20,5 GBresto da máquina 3,8 GBestável');
  const [hive, rest] = screen.getByTestId('memory-bar').children;
  expect(Number.parseFloat((hive as HTMLElement).style.width)).toBeCloseTo(64.1, 1);
  expect(Number.parseFloat((rest as HTMLElement).style.width)).toBeCloseTo(11.9, 1);
  expect(chart('cpu nos últimos 30 minutos').querySelectorAll('path')).toHaveLength(2);
  expect(chart('memória nos últimos 30 minutos: estável')).toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('with nothing read every figure is a dash, with no word and no alert (#984)', () => {
  show(undefined, {});
  expect(rows()).toEqual([['cpu', '—', '—'], ['memória', '', '—'], ['swap', '—', '—'], ['disco', '—', 'worktrees —']]);
  expect(screen.getByTestId('memory-legend')).toHaveTextContent('Hive —resto da máquina ——');
  expect(screen.getByTestId('memory-bar')).toBeEmptyDOMElement();
  expect(chart('memória nos últimos 30 minutos').querySelector('path')).toBeNull();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('with pressure absent there is no word and no alert, whatever the memory used (#984)', () => {
  show(healthOf({ machine: { pressure: undefined, memory: { used: 31.9 * GB, total: 32 * GB } }, notRunning: HELD }));
  expect(rows()[1]).toEqual(['memória', '', '31,9 / 32 GB']);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('under high pressure the alert names who holds memory and the figures take the waiting colour, the bar staying neutral (#984)', () => {
  show(high({ history: RISING, notRunning: HELD }));
  expect(screen.getByRole('status')).toHaveTextContent('memória em pressão alta · swap subindo#2 e #3 não estão executando e seguram 4,6 GB.');
  expect(screen.getByText('pressão alta')).toHaveClass('text-waiting');
  expect(screen.getByText('2,1 GB')).toHaveClass('text-waiting');
  expect(rows()[2]).toEqual(['swap', '2,1 GB', 'subindo']);
  expect(screen.getByTestId('memory-legend')).toHaveTextContent('+6,7 GB em 30 min');
  expect(chart('memória nos últimos 30 minutos: subindo').innerHTML).toContain('stroke-waiting');
  expect(chart('cpu nos últimos 30 minutos').innerHTML).not.toContain('waiting');
  expect(screen.getByTestId('memory-bar').outerHTML).not.toContain('waiting');
});

test('high pressure with nobody to name shows the alert\'s title alone; one name is in the singular (#984)', () => {
  const { rerender } = show(high());
  expect(screen.getByRole('status')).toHaveTextContent(/^memória em pressão alta$/);
  rerender(<SidebarMachine health={high({ notRunning: { at: NOW, activities: [] } })} activities={MONITOR_ACTIVITIES} now={NOW} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^memória em pressão alta$/);
  rerender(<SidebarMachine health={high({ notRunning: { at: NOW, activities: [HELD.activities[0]] } })} activities={MONITOR_ACTIVITIES} now={NOW} />);
  expect(screen.getByRole('status')).toHaveTextContent('#2 não está executando e segura 3 GB.');
});

test('a name of the alert focuses its panel (#984)', () => {
  act(() => setPanelsInView(['I1', 'I3']));
  show(high({ notRunning: HELD }));
  fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: '#3' }));
  expect(readMonitorFocus().focused).toBe('I3');
});

test('a young history says the minutes it covers, and no trend before 5 of them (#984)', () => {
  const { rerender } = show(healthOf({ history: { cpu: series(3, () => 40), memory: series(3, () => 24 * GB), swap: series(3) } }));
  expect(rows()[0][2]).toBe('média de 3 min 40%');
  expect(rows()[2][2]).toBe('—');
  const memory = series(12, (i) => (i < 36 ? 22 : 24) * GB);
  rerender(<SidebarMachine health={healthOf({ history: { memory } })} activities={MONITOR_ACTIVITIES} now={NOW} />);
  expect(screen.getByTestId('memory-legend')).toHaveTextContent('+2 GB em 12 min');
});

test('each distro has its row, its own pressure on it alone (#984)', () => {
  const memory = { used: 4.1 * GB, total: 16 * GB };
  show(healthOf({ machine: { platform: 'win32' }, distros: [{ machine: 'wsl:Debian', memory, pressure: 'high' }, { machine: 'wsl:Ubuntu' }] }));
  expect(rows().slice(-2)).toEqual([['WSL', 'Debian · pressão alta', '4,1 / 16 GB'], ['', 'Ubuntu', '—']]);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('a partial measure of the worktrees names what it left out (#984)', () => {
  show(healthOf(), { worktrees: { ...SIZE, unread: ['site'], notRunning: ['loja'] } });
  expect(screen.getByText('worktrees 18 GB')).toHaveAttribute('title', 'fora da conta: site, loja');
});

test('the title says the system and its cores, or the pressure in their place (#984)', () => {
  const { container, rerender } = render(<MachineAside machine={healthOf().machine} />);
  expect(container).toHaveTextContent(/^macOS · 10 núcleos$/);
  rerender(<MachineAside machine={{ platform: 'win32', cores: 16, pressure: 'high' }} />);
  expect(container).toHaveTextContent(/^pressão alta · Windows$/);
  expect(screen.getByText('pressão alta')).toHaveClass('text-waiting');
  rerender(<MachineAside machine={{ platform: 'freebsd' }} />);
  expect(container).toHaveTextContent(/^freebsd$/);
  rerender(<MachineAside />);
  expect(container).toBeEmptyDOMElement();
});
