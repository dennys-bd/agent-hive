import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { DetailMenu } from '@/components/DetailMenu';
import { setLanguage } from '@/i18n';
import type { State, Task } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { withPointedWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';

// #1393: concluir… in the details menu of a task outside the flow, right before the destructive items and not in their colour
const OUTSIDE: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, boardColumn: 'Ready', auto: true };
const state = (task: Task): State => withPointedWork({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], ...flowed([{ name: 'dev', from: { board: ['Ready'] }, prompt: 'x' }], []), tasks: [task], sourceOrder: [], localCount: 0,
  benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {},
  commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
const items = (): string[] => [...screen.getByRole('menu').querySelectorAll('[role^="menuitem"]')].map((el) => el.textContent ?? '');
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }))); });

test('the details\' ⋯ has concluir… before excluir atividade, and none for a task in a flow (#1393)', async () => {
  const user = userEvent.setup();
  // one open: a dropdown does not open twice in a file here, so the open menu is re-rendered from a task in a flow to one outside it
  const inFlow: Task = { ...OUTSIDE, stage: 'dev' };
  const { rerender } = render(<DetailMenu task={inFlow} state={state(inFlow)} />);
  await user.click(screen.getByRole('button'));
  await screen.findByRole('menu');
  expect(items()).not.toContain('concluir…');
  rerender(<DetailMenu task={OUTSIDE} state={state(OUTSIDE)} />);
  const item = await screen.findByRole('menuitem', { name: 'concluir…' });
  expect(item).not.toHaveClass('text-destructive');
  expect(items().indexOf('concluir…')).toBe(items().findIndex((name) => name.startsWith('excluir atividade')) - 1);
  await user.click(item);
  expect(await screen.findByRole('alertdialog', { name: 'Concluir a tarefa' })).toBeInTheDocument();
});
