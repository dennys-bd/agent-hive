import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DevToolsTip } from '@/components/tour/DevToolsTip';
import { setLanguage, t } from '@/i18n';
import { resetViewState } from '@/lib/view-state';
import type { DevToolsInfo } from '../../src/types';

// When the Developer Tools tip shows (#937)
const APP = { id: 'com.agenthive.app', name: 'Agent Hive', isHive: true };
const info = (status: 'notAllowed' | 'reopen' | 'allowed', losses = 0, app = APP): DevToolsInfo => ({ supported: true, status, app, losses });
const tip = (known: DevToolsInfo | undefined) => <DevToolsTip devTools={{ info: known, known, refresh: async () => undefined }} onClose={vi.fn()} />;

beforeEach(() => { setLanguage('en'); resetViewState(); });
afterEach(() => resetViewState());

test('shows while the permission is missing or waits for a reopen, and on nothing else (#937)', () => {
  const { rerender } = render(tip(info('notAllowed')));
  expect(screen.getByRole('dialog', { name: t('devTools.title') })).toBeInTheDocument();
  rerender(tip(info('reopen')));
  expect(screen.getByRole('dialog', { name: t('devTools.reopen.title', { app: 'Agent Hive' }) })).toBeInTheDocument();
  for (const known of [undefined, { supported: false }, { supported: true, status: 'unknown' }, info('allowed')] as const) {
    rerender(tip(known));
    expect(screen.queryByRole('dialog'), JSON.stringify(known)).toBeNull();
  }
});

test('don\'t show again holds for that app until it loses the permission again, and the lost words show then (#937)', async () => {
  const user = userEvent.setup();
  const { unmount } = render(tip(info('notAllowed')));
  await user.click(screen.getByRole('button', { name: t('devTools.dismiss') }));
  expect(screen.queryByRole('dialog')).toBeNull();
  unmount();
  const next = render(tip(info('notAllowed')));
  expect(screen.queryByRole('dialog')).toBeNull();
  next.rerender(tip(info('notAllowed', 0, { id: 'com.example.terminal', name: 'Terminal', isHive: false })));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  next.rerender(tip(info('notAllowed', 1)));
  expect(screen.getByRole('dialog', { name: t('devTools.lost.title') })).toBeInTheDocument();
});

test('a dismissed tip still says how to reopen once the switch is on (#937)', () => {
  resetViewState({ devToolsTip: { [APP.id]: 0 } });
  render(tip(info('reopen')));
  expect(screen.getByRole('dialog', { name: t('devTools.reopen.title', { app: 'Agent Hive' }) })).toBeInTheDocument();
});
