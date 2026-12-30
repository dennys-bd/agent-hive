import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { Flow } from '@/components/Flow';
import { setLanguage } from '@/i18n';
import type { State, Task } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { flowed } from '../fixtures/main-flow.js';
import { firstFlow } from './flow-of.js';

// Its own file: Radix's ContextMenu opens once per file under jsdom, so every state arrives through rerender and the pick comes last (#1394).
const state = (extra: Partial<Task> = {}): State => ({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], ...flowed([{ name: 'dev', from: { board: ['Ready'] }, prompt: 'x' }], []),
  tasks: [{ item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true, ...extra }], sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [],
  usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT,
  approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
const view = (s: State) => <Flow state={s} flow={firstFlow(s)} />;
const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });

test('a right-click offers priorizar and despriorizar under começar sozinho, with the design\'s titles; the one in use reads voltar à ordem normal and posts it (#1394)', async () => {
  const { rerender } = render(view(state()));
  fireEvent.contextMenu(screen.getByText('#1 Task 1').closest('li')!);
  const first = await screen.findByRole('menuitem', { name: 'priorizar' });
  expect(first.previousElementSibling).toHaveTextContent(/^começar sozinho/);
  expect(first).toHaveAttribute('title', 'fica em primeiro na ordem da automação, à frente de qualquer etapa, até começar');
  const last = screen.getByRole('menuitem', { name: 'despriorizar' });
  expect(last).toHaveAttribute('title', 'fica em último na ordem da automação, até começar');
  expect(last.nextElementSibling).toHaveTextContent(/^mover para/);
  rerender(view(state({ priority: -1 })));
  expect(screen.getByRole('menuitem', { name: 'priorizar' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'despriorizar' })).not.toBeInTheDocument();
  const back = screen.getByRole('menuitem', { name: 'voltar à ordem normal' });
  expect(back).toHaveAttribute('title', 'volta ao lugar que a etapa e a posição dela na etapa dão');
  fireEvent.click(back);
  await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith('/tasks/I1/priority', expect.objectContaining({ method: 'POST', body: JSON.stringify({ to: 'normal' }) })));
});
