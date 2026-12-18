import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { Flow } from '@/components/Flow';
import { setLanguage } from '@/i18n';
import type { Worker, Stage, State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { movedWork, type WithWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';
import { firstFlow } from './flow-of.js';

// Its own file (HIVE-2), like TaskMenu.wait.test.tsx: Radix's ContextMenu opens once per file under jsdom, and selecting an item closes it.
const stages: Stage[] = [
  { name: 'spec', from: { board: ['Backlog'] }, prompt: '/hive-spec {url}' },
  { name: 'wait', from: { board: ['Ready'] }, action: 'wait', conditions: ['approval'] },
];
const AT = '2026-09-26T10:00:00.000Z';
const task: WithWork = {
  item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: 'https://github.com/acme/r/issues/1' }, stage: 'wait', boardColumn: 'Ready', auto: true,
  approval: { since: AT }, wait: { stage: 'wait', since: AT, passed: [] },
};
const sessions = [{ id: 'a1b2c3d4-0000-4000-8000-000000000001', startedAt: AT, stages: ['spec'], agent: 'claude' as const, lastUsedAt: AT }]; // #629: the record's
const workers: Worker[] = [{ id: 's1', status: 'empty' }];
const state: State = movedWork<State>({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers, terminals: [], ...flowed(stages, []), tasks: [task], sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [{ id: 'a-I1', taskIds: ['I1'], sessions }], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'],
  sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });

test('the task menu on a task in a wait on approval whose previous stage ran offers Aprovar and Enviar feedback…, which opens the feedback dialog (HIVE-2, #379)', async () => {
  render(<Flow state={state} flow={firstFlow(state)} />);
  fireEvent.contextMenu(screen.getByText('#1 Task 1').closest('li')!);
  expect(await screen.findByRole('menuitem', { name: 'aprovar' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('menuitem', { name: 'enviar feedback…' }));
  await waitFor(() => expect(screen.getByRole('dialog', { name: 'enviar feedback…' })).toBeInTheDocument());
});
