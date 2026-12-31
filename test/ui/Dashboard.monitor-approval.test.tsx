import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { State } from '../../src/types';
import { Dashboard } from '@/components/Dashboard';
import { awaitingState } from './approval-state';
import { measure, pin, posts, setUpPanels, tearDownPanels } from './monitor-panel-harness';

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

test('a task waiting for approval is approved from its panel in the monitor (#966)', async () => {
  const waiting = awaitingState({ onApprove: [] });
  const state: State = { ...waiting, activities: waiting.activities.map((activity) => ({ ...activity, worktree: '/wt' })) }; // what lists it as an activity
  pin('I1');
  render(<Dashboard state={state} locale="pt-BR" tick={0} onSelect={vi.fn()} />);
  fireEvent.keyDown(window, { key: '3', code: 'Digit3', ctrlKey: true });
  measure();
  fireEvent.click(within(screen.getByRole('region', { name: '#1 Task 1' })).getByRole('button', { name: 'aprovar' }));
  await waitFor(() => expect(posts()).toContain('/activities/a-I1/approve'));
});
