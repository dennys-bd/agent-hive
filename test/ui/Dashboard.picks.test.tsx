import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Dashboard } from '@/components/Dashboard';
import { setLanguage } from '@/i18n';
import type { NextPicks } from '../../src/types';
import { idle, LIMITS, stateOf } from './picks-fixtures';
import { FakeWebSocket, resetFakes } from './xterm-fakes';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));

beforeEach(() => {
  setLanguage('en');
  resetFakes();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(() => vi.unstubAllGlobals());

const board = (picks?: NextPicks) => <Dashboard state={stateOf([idle(1)])} effective={LIMITS} picks={picks} locale="en" tick={0} onSelect={() => undefined} />;

test('Dashboard hands the picks to the flow\'s cards; without any there is no place (#1394)', () => {
  const { rerender } = render(board());
  fireEvent.click(screen.getByRole('button', { name: 'tasks' })); // the window opens on Activities (#746)
  expect(screen.queryByText(/^next ·/)).not.toBeInTheDocument();
  rerender(board({ places: { I1: 1 }, holds: {} }));
  expect(screen.getByText('next · 1st')).toBeInTheDocument();
});
