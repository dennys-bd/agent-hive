import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { ToursGroup } from '@/components/settings/ToursGroup';
import type { DevTools } from '@/hooks/use-dev-tools';
import { setLanguage, t } from '@/i18n';
import { resetViewState } from '@/lib/view-state';
import type { DevToolsInfo } from '../../src/types';

// Settings › app, "tour and tips" (#937)
const HIVE = { id: 'com.agenthive.app', name: 'Agent Hive', isHive: true };
const TERMINAL = { id: 'com.example.terminal', name: 'Terminal', isHive: false };
const info = (status: 'notAllowed' | 'reopen' | 'allowed', app = HIVE): DevToolsInfo => ({ supported: true, status, app, losses: 0 });
const refresh = vi.fn(async () => undefined);
const devTools = (known: DevToolsInfo | undefined): DevTools => ({ info: known, known, refresh });
const onReplay = vi.fn();
const group = (known: DevToolsInfo | undefined) => <ToursGroup devTools={devTools(known)} onReplay={onReplay} />;
const how = (): string | null | undefined => screen.queryByRole('button', { name: /^how to/ })?.textContent;

beforeEach(() => { setLanguage('en'); resetViewState(); refresh.mockClear(); onReplay.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

test('the four statuses, each with its hint and its way on; the check runs again when the section opens (#937)', () => {
  const { rerender } = render(group(info('notAllowed')));
  expect(refresh).toHaveBeenCalledTimes(1);
  const card = screen.getByRole('region', { name: t('settings.tours') });
  const shows = (label: Parameters<typeof t>[0], hint: string, button: string | undefined): void => {
    expect(within(card).getByText(t(label))).toBeInTheDocument();
    expect(within(card).getByText(hint)).toBeInTheDocument();
    expect(how()).toBe(button);
  };
  shows('settings.devTools.notAllowed', t('settings.devTools.notAllowed.hint', { app: 'Agent Hive' }), 'how to allow');
  rerender(group(info('reopen', TERMINAL)));
  shows('settings.devTools.reopen', 'the permission only takes effect when Terminal, which the Hive was started from, reopens. until then, the workers stay slow.', 'how to reopen');
  rerender(group(info('allowed')));
  shows('settings.devTools.allowed', 'macOS does not check what Agent Hive opens.', undefined);
  rerender(group({ supported: true, status: 'unknown' }));
  shows('settings.devTools.unknown', t('settings.devTools.unknown.hint'), 'how to allow');
});

test('where the permission does not apply, or before the first answer, only the tour\'s row shows (#937)', () => {
  const { rerender } = render(group({ supported: false }));
  expect(screen.queryByText(t('settings.devTools'))).toBeNull();
  rerender(group(undefined));
  expect(screen.queryByText(t('settings.devTools'))).toBeNull();
  expect(screen.getByRole('button', { name: t('settings.tours.replay') })).toBeEnabled();
});

test('how to allow opens the card over the save bar; its × closes it, and so does the permission once it counts (#937)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(group(info('notAllowed')));
  await user.click(screen.getByRole('button', { name: t('settings.devTools.howToAllow') }));
  expect(screen.getByRole('dialog', { name: t('devTools.title') })).toHaveClass('bottom-20');
  expect(screen.queryByRole('button', { name: t('devTools.dismiss') })).toBeNull();
  await user.click(screen.getByRole('button', { name: t('settings.devTools.close') }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(screen.getByRole('button', { name: t('settings.devTools.howToAllow') }));
  rerender(group(info('allowed')));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a failed check while the card is open changes the row alone: the card keeps the app and its restart (#937)', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('hive', { restartApp: vi.fn() });
  const { rerender } = render(group(info('reopen')));
  await user.click(screen.getByRole('button', { name: t('settings.devTools.howToReopen') }));
  rerender(<ToursGroup devTools={{ info: { supported: true, status: 'unknown' }, known: info('reopen'), refresh }} onReplay={onReplay} />);
  expect(screen.getByText(t('settings.devTools.unknown'))).toBeInTheDocument();
  expect(within(screen.getByRole('dialog', { name: t('devTools.reopen.title', { app: 'Agent Hive' }) })).getByRole('button', { name: t('devTools.restart') })).toBeInTheDocument();
});

test('a check that fails after the permission was there still opens the card (#937)', async () => {
  const user = userEvent.setup();
  render(<ToursGroup devTools={{ info: { supported: true, status: 'unknown' }, known: info('allowed'), refresh }} onReplay={onReplay} />);
  await user.click(screen.getByRole('button', { name: t('settings.devTools.howToAllow') }));
  expect(screen.getByRole('dialog', { name: t('devTools.title') })).toHaveTextContent(t('devTools.app.unknown'));
});

test('the card does not restart the Hive over unsaved settings (#937)', async () => {
  const user = userEvent.setup();
  const restartApp = vi.fn(async () => true);
  vi.stubGlobal('hive', { restartApp });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  render(<Settings info={{ configured: true, home: '/home', language: 'en', tools: [], agents: [] }} view={{ section: 'app' }} tours={{ devTools: devTools(info('reopen')), onReplay }} onSaved={vi.fn()} onCancel={vi.fn()} />);
  await user.type(screen.getByLabelText(t('settings.terminalFont')), 'x');
  await user.click(screen.getByRole('button', { name: t('settings.devTools.howToReopen') }));
  await user.click(screen.getByRole('button', { name: t('devTools.restart') }));
  expect(restartApp).not.toHaveBeenCalled();
});

test('replay leaves Settings at once with no edit, and asks before dropping edits (#937)', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
  const setup = { configured: true, home: '/home', language: 'en', tools: [], agents: [] } as const;
  render(<Settings info={{ ...setup, tools: [], agents: [] }} view={{ section: 'app' }} tours={{ devTools: devTools({ supported: false }), onReplay }} onSaved={vi.fn()} onCancel={vi.fn()} />);
  const replay = screen.getByRole('button', { name: t('settings.tours.replay') });
  await user.click(replay);
  expect(onReplay).toHaveBeenCalledTimes(1);
  await user.type(screen.getByLabelText(t('settings.terminalFont')), 'x');
  await user.click(replay);
  expect(onReplay).toHaveBeenCalledTimes(1);
  await user.click(within(await screen.findByRole('alertdialog', { name: t('confirm.title.discardSettings') })).getByRole('button', { name: t('settings.discard.confirm') }));
  expect(onReplay).toHaveBeenCalledTimes(2);
});
