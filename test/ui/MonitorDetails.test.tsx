import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MonitorDetails } from '@/components/monitor/MonitorDetails';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { updateMonitorView, withShown } from '@/lib/monitor-view';
import { resetViewState } from '@/lib/view-state';
import { taskPairOf } from '../fixtures/work';
import { liveTask, localOf, runOf, S1, S2, sessionOf, taskOf, terminalOf } from './monitor-panel-harness';

// The monitor's detalhes (#968): a summary of the focused activity, saying what its panel says
const openActivity = vi.fn();
const openRun = vi.fn();
beforeEach(() => {
  setLanguage('pt');
  resetViewState();
  openActivity.mockClear();
  openRun.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[{"name":"hive","branch":"main"}]', { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(() => vi.unstubAllGlobals());

const show = (activity: Activity) => render(<MonitorDetails activity={activity} workers={[]} openActivity={openActivity} openRun={openRun} />);
// Each row of the summary, its name and its value
const facts = (): (string | null)[][] => {
  const values = screen.getAllByRole('definition');
  return screen.getAllByRole('term').map((term, i) => [term.textContent, values[i].textContent]);
};
const USED = { tokens: 12_300, ms: 9_060_000, waitingMs: 0 };

test('a task: its title, status, stage, time and branch, the branch whole in its tooltip (#968)', () => {
  show({ ...liveTask('I1', 'W1', S1), ...taskPairOf('I1', { branch: 'hive/1-task-1' }, { usage: { ...USED, parts: [USED] } }) });
  expect(screen.getByText('#1 Task 1')).toBeInTheDocument();
  expect(facts()).toEqual([['status', 'trabalhando'], ['etapa', 'dev'], ['tempo', '2h31m'], ['branch', 'hive/1-task-1']]);
  expect(screen.getByTitle('trabalhando')).toHaveClass('text-working');
  expect(screen.getByTitle('hive/1-task-1')).toHaveClass('font-mono');
});

test('a task outside the flow has no etapa, and a row with no value is not drawn (#968)', () => {
  const activity = taskOf('I1');
  show({ ...activity, task: { ...activity.task, stage: undefined } });
  expect(facts().map(([name]) => name)).toEqual(['status', 'tempo']);
});

test('a local activity: its status and its checkout\'s branch alone (#968)', async () => {
  show(localOf());
  expect(await screen.findByText('main')).toBeInTheDocument();
  expect(facts()).toEqual([['status', 'vazio'], ['branch', 'main']]);
  expect(screen.queryByText('sessões')).not.toBeInTheDocument();
});

test('the sessions and terminals as the panel\'s chips, exibida on the one it shows, which follows a pick there (#968)', () => {
  show(taskOf('I1', {
    sessions: [{ session: sessionOf(S1, '2026-07-05T10:00:00.000Z'), status: 'empty' }, { session: sessionOf(S2), status: 'empty' }], terminals: [terminalOf('T1')],
  }));
  const marked = (): boolean[] => screen.getAllByRole('listitem').map((row) => row.textContent?.includes('exibida') ?? false);
  expect(screen.getByRole('list', { name: 'sessões' })).toBeInTheDocument();
  expect(screen.getAllByRole('listitem')[2]).toHaveTextContent('terminal');
  act(() => updateMonitorView((view) => withShown(view, 'I1', { sessionId: S1 })));
  expect(marked()).toEqual([true, false, false]);
  act(() => updateMonitorView((view) => withShown(view, 'I1', { sessionId: S2 })));
  expect(marked()).toEqual([false, true, false]);
});

test('abrir em atividades, with its key beside it, opens the session the panel shows (#968)', async () => {
  const user = userEvent.setup();
  const run = runOf('W1');
  show(taskOf('I1', { runs: [run], sessions: [{ session: sessionOf(S1), run, status: 'working' }] }));
  const button = screen.getByRole('button', { name: /^abrir em atividades/ });
  expect(button).toHaveTextContent('Ctrl+Shift+Enter');
  await user.click(button);
  expect(openRun).toHaveBeenCalledExactlyOnceWith('I1', 'W1');
});
