import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DetailPanel } from '@/components/DetailPanel';
import { setLanguage } from '@/i18n';
import type { State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { flowed } from '../fixtures/main-flow.js';
import { movedWork, type WithWork } from '../fixtures/work';

// Prioritize and deprioritize in the details' ⋯ (#1394), and what the start row says of them.
vi.mock('@/hooks/use-comments', () => ({ useComments: () => ({ kind: 'unsupported' }) }));
vi.mock('@/hooks/use-task-files', () => ({ useTaskFiles: () => [] }));

const task: WithWork = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const panel = (extra: Partial<WithWork> = {}) => {
  const state: State = movedWork<State>({
    signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], ...flowed([{ name: 'dev', from: { board: ['Ready'] }, prompt: 'x' }], []), tasks: [{ ...task, ...extra }], sourceOrder: [], localCount: 0,
    benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {},
    deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
  });
  return <DetailPanel state={state} selected={{ taskId: 'I1' }} locale="en" isShown onClose={() => {}} />;
};
const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('en'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

async function pick(name: string): Promise<void> {
  const user = userEvent.setup();
  screen.getByRole('button', { name: 'more actions' }).focus();
  await user.keyboard('{Enter}');
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name }));
}

test.each([
  [undefined, 'prioritize', 'first'], [undefined, 'deprioritize', 'last'],
  [2, 'back to the normal order', 'normal'], [2, 'deprioritize', 'last'],
  [-1, 'prioritize', 'first'], [-1, 'back to the normal order', 'normal'],
])('with priority %s the ⋯ item "%s" posts %s (#1394)', async (priority, name, to) => {
  render(panel(priority === undefined ? {} : { priority }));
  await pick(name);
  expect(fetchMock).toHaveBeenLastCalledWith('/tasks/I1/priority', expect.objectContaining({ method: 'POST', body: JSON.stringify({ to }) }));
});

test('a running task has neither item (#1394)', async () => {
  const user = userEvent.setup();
  render(panel({ workerId: 's1' }));
  screen.getByRole('button', { name: 'more actions' }).focus();
  await user.keyboard('{Enter}');
  const menu = await screen.findByRole('menu');
  expect(within(menu).queryByRole('menuitem', { name: /prioriti/ })).not.toBeInTheDocument();
  expect(within(menu).queryByRole('menuitem', { name: 'back to the normal order' })).not.toBeInTheDocument();
});

test('the start row says who put the task first or last, in both languages, only while its auto is on (#1394)', () => {
  const start = (label: string): Element | null => screen.getByText(label, { selector: 'dt' }).nextElementSibling;
  const { rerender } = render(panel({ priority: 1 }));
  expect(start('start')).toHaveTextContent(/^auto · prioritized by you$/);
  rerender(panel({ priority: -1 }));
  expect(start('start')).toHaveTextContent(/^auto · deprioritized by you$/);
  rerender(panel({ priority: 1, auto: false }));
  expect(start('start')).toHaveTextContent(/^by you$/);
  setLanguage('pt');
  rerender(panel({ priority: 1 }));
  expect(start('início')).toHaveTextContent(/^auto · priorizada por você$/);
  rerender(panel({ priority: -1 }));
  expect(start('início')).toHaveTextContent(/^auto · despriorizada por você$/);
});
