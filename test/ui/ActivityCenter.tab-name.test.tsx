import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LiveRun } from '../../src/task-runs';
import { Center, resetCenterTest, seed, SHELL } from './center-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FakeTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));

// #1267: a tab's text is its run's label, its tooltip the whole identity
const S = '750fe5b0-0000-4000-8000-000000000001';
const DESIGNER: LiveRun = { ptyId: 'W1', label: 'designer · 750fe5b0', kind: 'session', agent: 'claude', session: '750fe5b0', identity: { agent: 'claude', specializedAgent: 'hive:designer', id: S } };
const TIP = 'claude · hive:designer · 750fe5b0';
const only = (ref: { ptyId: string; sessionId?: string }) => seed({ root: { kind: 'group', id: 'g1', tabs: [{ kind: 'run', ...ref }], active: 0 }, focused: 'g1' });
const tab = () => screen.getByRole('tab');
beforeEach(resetCenterTest);
afterEach(() => vi.unstubAllGlobals());

test('a live, a sleeping and a restored session\'s tab read the same name and tooltip, at most 200px wide (#1267)', () => {
  only({ ptyId: 'W1', sessionId: S });
  const { rerender } = render(<Center runs={[DESIGNER]} />);
  const isNamed = (): void => {
    expect(tab()).toHaveTextContent(/^designer · 750fe5b0$/);
    expect(tab()).toHaveAttribute('title', TIP);
  };
  isNamed();
  expect(tab().closest('[data-tab-key]')).toHaveClass('max-w-[200px]');
  expect(screen.getByText('designer · 750fe5b0')).toHaveClass('truncate');
  rerender(<Center runs={[]} slept={[{ run: DESIGNER, sessionId: S }]} />);
  isNamed();
  rerender(<Center runs={[]} keptSessions={[{ id: S, startedAt: '', stages: [], agent: 'claude', lastUsedAt: '', launch: { specializedAgent: 'hive:designer' } }]} />);
  isNamed();
});

test('a terminal\'s tab has no tooltip of its own, unless a captured session runs in it (#1267)', () => {
  only({ ptyId: 'W3' });
  const { rerender } = render(<Center runs={[SHELL]} />);
  expect(tab()).not.toHaveAttribute('title');
  rerender(<Center runs={[{ ...SHELL, label: DESIGNER.label, identity: DESIGNER.identity }]} />);
  expect(tab()).toHaveAttribute('title', TIP);
});
