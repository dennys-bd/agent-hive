import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ViewRail, type ViewRailProps } from '@/components/ViewRail';
import { setLanguage } from '@/i18n';
import { HEALTH_POLL_MS } from '@/hooks/use-health';
import { setShortcuts } from '@/lib/shortcut-bindings';

const MARK = 'shadow-[inset_2px_0_0_var(--foreground)]';
const props = (overrides: Partial<ViewRailProps> = {}): ViewRailProps => ({ center: 'activities', onView: vi.fn(), hasWaiting: false, onOpenShortcuts: vi.fn(), onOpenSettings: vi.fn(), ...overrides });
const rail = (): HTMLElement => screen.getByRole('navigation', { name: 'views' });
const buttons = (): HTMLButtonElement[] => within(rail()).getAllByRole('button');
const button = (name: string): HTMLElement => within(rail()).getByRole('button', { name });

const answer = (pressure?: string): Response => new Response(JSON.stringify({ machine: { platform: 'darwin', pressure }, daemon: {}, history: { cpu: [], memory: [] } }));
const healthFetch = (respond: () => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(respond));
const healthDot = (): Element | null => rail().querySelector('[data-health-dot]');
const settled = () => act(() => vi.advanceTimersByTimeAsync(0));
const nextRead = () => act(() => vi.advanceTimersByTimeAsync(HEALTH_POLL_MS));

beforeEach(() => {
  setLanguage('pt');
  healthFetch(async () => answer('normal'));
});
afterEach(() => {
  setShortcuts({});
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('the views at the top, monitor third, a spacer, then report a problem, the shortcut map and Settings at the bottom (#220, #736, #963)', () => {
  render(<ViewRail {...props()} />);
  expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual(['atividades', 'tarefas', 'monitor', 'plugins', 'benchmark', 'reportar problema', 'mapa de atalhos', 'configurações']);
  expect(button('benchmark').nextElementSibling?.tagName).toBe('DIV'); // the spacer that pushes the last ones down
});

test('the shown view\'s button is the current page with the inset marker, the other muted; switching center moves both (#220)', () => {
  const { rerender } = render(<ViewRail {...props()} />);
  const activities = button('atividades');
  const flow = button('tarefas');
  expect(activities).toHaveAttribute('aria-current', 'page');
  expect(activities).toHaveClass(MARK, 'text-foreground');
  expect(flow).not.toHaveAttribute('aria-current');
  expect(flow).not.toHaveClass(MARK);
  expect(flow).toHaveClass('text-muted-foreground');
  rerender(<ViewRail {...props({ center: 'automation' })} />);
  expect(flow).toHaveAttribute('aria-current', 'page');
  expect(flow).toHaveClass(MARK);
  expect(activities).not.toHaveAttribute('aria-current');
  expect(activities).not.toHaveClass(MARK);
});

test('a click on activities or flow calls onView with its tab (#220)', async () => {
  const user = userEvent.setup();
  const onView = vi.fn();
  render(<ViewRail {...props({ onView })} />);
  await user.click(button('tarefas'));
  await user.click(button('atividades'));
  expect(onView.mock.calls).toEqual([['automation'], ['activities']]);
});

test('monitor is a view as the others: enabled, named the same in both languages, the current page when shown, and a click calls onView with its tab (#963)', async () => {
  const user = userEvent.setup();
  const onView = vi.fn();
  const { rerender } = render(<ViewRail {...props({ onView })} />);
  expect(button('monitor')).toBeEnabled();
  await user.click(button('monitor'));
  expect(onView.mock.calls).toEqual([['monitor']]);
  setLanguage('en');
  rerender(<ViewRail {...props({ onView, center: 'monitor' })} />);
  expect(button('monitor')).toHaveAttribute('aria-current', 'page');
});

test('the activities button carries the waiting dot with hasWaiting, and none without (#220)', () => {
  const { rerender } = render(<ViewRail {...props()} />);
  expect(rail().querySelector('[data-waiting-dot]')).toBeNull();
  rerender(<ViewRail {...props({ hasWaiting: true })} />);
  expect(rail().querySelectorAll('[data-waiting-dot]')).toHaveLength(1);
  expect(button('atividades').querySelector('[data-waiting-dot]')).toHaveClass('bg-waiting', 'size-1.5', 'ring-background');
});

test('the keyboard and settings buttons call their openers; each title is the name and its key, an unbound key the name alone (#220)', async () => {
  const user = userEvent.setup();
  const onOpenShortcuts = vi.fn();
  const onOpenSettings = vi.fn();
  const { rerender } = render(<ViewRail {...props({ onOpenShortcuts, onOpenSettings })} />);
  // jsdom runs as off macOS: CmdOrCtrl reads Ctrl
  expect(buttons().map((b) => b.title)).toEqual(['atividades Ctrl+1', 'tarefas Ctrl+2', 'monitor Ctrl+3', 'plugins Ctrl+4', 'benchmark Ctrl+5', 'reportar problema', 'mapa de atalhos Ctrl+/', 'configurações Ctrl+,']);
  await user.click(button('mapa de atalhos'));
  await user.click(button('configurações'));
  expect(onOpenShortcuts).toHaveBeenCalledOnce();
  expect(onOpenSettings).toHaveBeenCalledOnce();
  setShortcuts({ viewActivities: null, shortcutMap: 'CmdOrCtrl+K' }); // a key turned off, a key rebound
  rerender(<ViewRail {...props({ onOpenShortcuts, onOpenSettings })} />);
  expect(button('atividades')).toHaveAttribute('title', 'atividades');
  expect(button('mapa de atalhos')).toHaveAttribute('title', 'mapa de atalhos Ctrl+K');
});

test('without an opener its button does not render; report a problem needs none (#220, #736)', () => {
  render(<ViewRail center="activities" onView={vi.fn()} hasWaiting={false} />);
  expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual(['atividades', 'tarefas', 'monitor', 'plugins', 'benchmark', 'reportar problema']);
});

test('high memory pressure puts a dot on monitor from every view, and it goes when the pressure is normal again (#983)', async () => {
  vi.useFakeTimers();
  healthFetch(async () => answer('high'));
  const { rerender } = render(<ViewRail {...props()} />);
  await settled();
  for (const center of ['activities', 'automation', 'monitor', 'plugins', 'benchmark'] as const) {
    rerender(<ViewRail {...props({ center })} />);
    expect(button('monitor · memória em pressão alta').querySelector('[data-health-dot]')).toHaveClass('bg-waiting', 'size-1.5', 'ring-background');
    expect(healthDot()).toHaveAttribute('aria-hidden', 'true');
    expect(rail().querySelector('[data-waiting-dot]')).toBeNull();
  }
  healthFetch(async () => answer('normal'));
  await nextRead();
  expect(healthDot()).toBeNull();
  expect(button('monitor')).toHaveAttribute('title', 'monitor Ctrl+3');
});

test.each<[string, () => Promise<Response>]>([
  ['normal', async () => answer('normal')],
  ['absent', async () => answer()],
  ['a failed read', () => Promise.reject(new Error('down'))],
  ['not a snapshot', async () => new Response('{"ok":true}')],
])('pressure %s: no dot on monitor, named as ever (#983)', async (_name, respond) => {
  vi.useFakeTimers();
  healthFetch(respond);
  render(<ViewRail {...props()} />);
  await settled();
  expect(healthDot()).toBeNull();
  expect(button('monitor')).toHaveAttribute('title', 'monitor Ctrl+3');
  expect(button('monitor')).toHaveAttribute('aria-label', 'monitor');
});

test('the waiting dot and the pressure dot show at once, each on its own button (#983)', async () => {
  healthFetch(async () => answer('high'));
  render(<ViewRail {...props({ hasWaiting: true })} />);
  await vi.waitFor(() => expect(healthDot()).not.toBeNull());
  expect(button('atividades').querySelector('[data-waiting-dot]')).not.toBeNull();
  expect(button('atividades').querySelector('[data-health-dot]')).toBeNull();
  expect(button('monitor · memória em pressão alta').querySelector('[data-waiting-dot]')).toBeNull();
});

test.each([
  ['pt', 'memória em pressão alta'],
  ['en', 'memory pressure is high'],
] as const)('%s: while the dot shows, monitor\'s title and name say why, with and without a key (#983)', async (language, words) => {
  vi.useFakeTimers();
  setLanguage(language);
  healthFetch(async () => answer('high'));
  const { rerender } = render(<ViewRail {...props()} />);
  await settled();
  const monitor = (): Element => healthDot()!.closest('button')!;
  expect(monitor()).toHaveAttribute('title', `monitor Ctrl+3 · ${words}`);
  expect(monitor()).toHaveAttribute('aria-label', `monitor · ${words}`);
  setShortcuts({ viewMonitor: null });
  rerender(<ViewRail {...props()} />);
  expect(monitor()).toHaveAttribute('title', `monitor · ${words}`);
});
