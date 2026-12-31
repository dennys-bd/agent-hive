import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { State } from '../../src/types';
import { Dashboard } from '@/components/Dashboard';
import { openPicker } from '@/lib/monitor-focus';
import { awaitingState } from './approval-state';
import { measure, pin, setUpPanels, tearDownPanels } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));
vi.mock('@/hooks/use-comments', () => ({ useComments: () => ({ kind: 'unsupported' }) }));
vi.mock('@/hooks/use-task-files', () => ({ useTaskFiles: () => [] }));

beforeEach(() => {
  setUpPanels();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(tearDownPanels);

test('a panel\'s picker lists the commands the state has for its workspace (#973)', () => {
  const waiting = awaitingState({ onApprove: [] });
  const state: State = { ...waiting, commands: { hive: ['seed', 'build'], other: ['deploy'] }, activities: waiting.activities.map((activity) => ({ ...activity, worktree: '/wt' })) };
  pin('I1');
  render(<Dashboard state={state} locale="pt-BR" tick={0} onSelect={vi.fn()} />);
  fireEvent.keyDown(window, { key: '3', code: 'Digit3', ctrlKey: true });
  measure();
  act(() => openPicker('I1'));
  expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual(['seed', 'build']);
});
