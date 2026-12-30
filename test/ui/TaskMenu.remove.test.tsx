import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { Flow } from '@/components/Flow';
import { setLanguage } from '@/i18n';
import type { Task, Worker, Stage, State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { activityIdOf, withPointedWork, type WithWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';
import { firstFlow } from './flow-of.js';

// Its own file (#355): Radix's ContextMenu opens once per file under jsdom (see Flow.contextmenu.test.tsx), so the menu is opened once
// and every state below arrives through rerender; the one confirm at the end closes it for good. The item id never changes between them:
// a new one would remount the task and close the menu, so the board task is the same task with local unset.
const stages: Stage[] = [{ name: 'dev', from: { board: ['Ready'] }, prompt: '/hive-build {url}' }];
const task = (extra: Partial<WithWork> = {}): WithWork => ({
  item: { itemId: 'local:1', id: 'HIVE-1', title: 'Local', body: '', url: '' }, stage: 'dev', boardColumn: '', auto: true, ...extra,
});
const RUNNING: Worker = { id: 's1', status: 'working', activityId: activityIdOf('local:1'), runId: 'W1' };
const state = (c: Task, workers: Worker[] = []): State => withPointedWork({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers, terminals: [], ...flowed(stages, []), tasks: [c], sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'],
  sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
const menu = (): HTMLElement => screen.getByRole('menu');
const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });

test('right-click › excluir tarefa…: on every task, a board one included (#1392), last, after excluir atividade…, in the destructive colour, disabled with the reason while a run holds it or a delete activity runs; stopped, it confirms that the worktree and branch go too and posts close with no body (#355, #542)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<Flow state={state(task())} flow={firstFlow(state(task()))} />);
  fireEvent.contextMenu(screen.getByText('#HIVE-1 Local').closest('li')!);
  expect(await screen.findByRole('menuitem', { name: 'abrir sessão livre…' })).toBeInTheDocument();
  expect(within(menu()).getByRole('menuitem', { name: 'excluir tarefa…' })).not.toHaveAttribute('data-disabled'); // #1392: a board task's too
  for (const [extra, reason] of [
    [{ leaving: true }, 'uma ação na source está em andamento'],
    [{ setup: { consoleId: 'C1', rows: [] } }, 'a worktree dela está sendo preparada'],
  ] as const) {
    const held = state(task({ ...extra } as Partial<WithWork>));
    rerender(<Flow state={held} flow={firstFlow(held)} />);
    const item = within(menu()).getByRole('menuitem', { name: /^excluir tarefa…/ });
    expect(item).toHaveAttribute('data-disabled');
    expect(within(item).getByText(reason)).toHaveClass('text-muted-foreground', 'text-xs');
  }

  rerender(<Flow state={state(task({ created: true, workerId: 's1' }), [RUNNING])} flow={firstFlow(state(task({ created: true, workerId: 's1' }), [RUNNING]))} />);
  const running = within(menu()).getByRole('menuitem', { name: /^excluir tarefa…/ });
  expect(running).toHaveAttribute('data-disabled');
  expect(within(running).getByText('um worker ou sessão está executando nessa tarefa')).toHaveClass('text-muted-foreground', 'text-xs');

  rerender(<Flow state={state(task({ created: true, deleting: true }))} flow={firstFlow(state(task({ created: true, deleting: true })))} />);
  const blocked = within(menu()).getByRole('menuitem', { name: /^excluir tarefa…/ });
  expect(within(blocked).getByText('a atividade já está sendo excluída')).toHaveClass('text-xs');
  expect(blocked).toHaveAttribute('data-disabled');
  expect(blocked).toHaveClass('text-muted-foreground');

  rerender(<Flow state={state(task({ created: true }))} flow={firstFlow(state(task({ created: true })))} />);
  const remove = within(menu()).getByRole('menuitem', { name: 'excluir tarefa…' });
  expect(remove).not.toHaveAttribute('data-disabled');
  expect(remove).toHaveClass('text-destructive', 'focus:text-destructive');
  expect(within(menu()).getAllByRole('menuitem').at(-1)).toBe(remove);
  expect(remove.previousElementSibling).toHaveTextContent(/^excluir atividade…/);
  await user.click(remove);
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('excluir esta tarefa? Ela sai do Hive de vez, e a worktree e a branch dela vão junto.');
  fireEvent.click(within(dialog).getByRole('button', { name: 'excluir' }));
  await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith('/tasks/local%3A1/close', expect.objectContaining({ method: 'POST', body: undefined })));
});
