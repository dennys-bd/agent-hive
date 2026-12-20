import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Flow } from '@/components/Flow';
import { taskAction } from '@/components/FlowTask';
import { setLanguage } from '@/i18n';
import type { Activity, Stage, State, StageCi, Task, WaitCondition, Worker } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, DELETE_ACTIVITY_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIGNALS_DEFAULTS } from '../../src/types';
import { activityIdOf, withWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';
import { firstFlow } from './flow-of.js';

// What a task in a wait shows on its card (#1189, #1268): one foot, and no list of conditions.
const since = '2026-12-01T10:00:00.000Z';
const wait: Stage = { name: 'wait', from: { board: ['Wait'] }, action: 'wait', conditions: ['approval', 'ci', 'reviews'] };
const stages: Stage[] = [{ name: 'dev', from: { board: ['Ready'] }, prompt: '/hive-build {url}' }, wait];
const task: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: 'https://github.com/acme/r/issues/1' }, stage: 'wait', boardColumn: 'Wait', auto: true };
const ci = (extra: Partial<StageCi> = {}): StageCi => ({ stage: 'wait', since, reran: [], ...extra });
const base = (workers: Worker[] = []): State => ({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers, terminals: [], ...flowed(stages, []), tasks: [task], sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'],
  sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
const at = (work: Partial<Activity>, workers: Worker[] = [], prs: { url: string; state: 'open' }[] = []): State =>
  withWork(base(workers), 'I1', { wait: { stage: 'wait', since, passed: [] }, ...work }, { prs });
const tile = (): HTMLElement => screen.getByText('#1 Task 1').closest('li')!;
const show = (state: State) => render(<Flow state={state} flow={firstFlow(state)} />);
const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('en'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const PR = [{ url: 'https://github.com/acme/r/pull/2', state: 'open' as const }];
const passed = (...conditions: WaitCondition[]): Partial<Activity> => ({ wait: { stage: 'wait', since, passed: conditions } });

test('while something outside holds the wait the foot says what, in light blue, with no button and no list, an approval pending or not, with an open PR or not (#1268)', async () => {
  const user = userEvent.setup();
  for (const [work, prs] of [[{ approval: { since } }, []], [{ approval: { since } }, PR], [passed('approval'), []], [passed('approval'), PR]] as const) {
    const onOpen = vi.fn();
    const state = at({ ...work, ci: ci({ done: 4, total: 6 }) }, [], [...prs]);
    render(<Flow state={state} flow={firstFlow(state)} onOpen={onOpen} />);
    const foot = within(tile()).getByText('waiting: CI · 4/6; reviews');
    expect(foot).toHaveClass('text-external', 'whitespace-normal');
    expect(foot).toHaveAttribute('title', 'CI: 4 of 6 checks done, 2 still running; reviews: pending');
    expect(tile()).toHaveClass('border-external');
    expect(within(tile()).queryByRole('button')).not.toBeInTheDocument();
    expect(within(tile()).queryByRole('list')).not.toBeInTheDocument();
    await user.click(screen.getByText('#1 Task 1'));
    expect(onOpen).toHaveBeenCalledWith('I1');
    cleanup();
  }
});

test('the foot drops a condition as it passes, and reads review with the approve button once only the approval is left, with an open PR or not (#1268)', async () => {
  const user = userEvent.setup();
  show(at({ approval: { since }, ...passed('ci') }));
  expect(within(tile()).getByText('waiting for reviews')).toHaveClass('text-external');
  for (const prs of [[], PR]) {
    cleanup();
    fetchMock.mockClear();
    show(at({ approval: { since }, ...passed('ci', 'reviews') }, [], prs));
    const foot = within(tile()).getByText('review');
    expect(foot).toHaveClass('text-review');
    expect(foot).toHaveAttribute('title', 'awaiting your approval');
    expect(tile()).toHaveClass('border-review');
    await user.click(within(tile()).getByRole('button', { name: 'approve' }));
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`/activities/${activityIdOf('I1')}/approve`);
  }
});

test('a CI with no re-run turns the foot and the border red, an approval pending or not; one awaiting a maintainer stays light blue (#1268)', () => {
  for (const work of [{ approval: { since } }, passed('approval')]) {
    show(at({ ...work, ci: ci({ noRerun: true }) }));
    expect(within(tile()).getByText('CI failed')).toHaveClass('text-destructive');
    expect(tile()).toHaveClass('border-destructive');
    cleanup();
  }
  show(at({ approval: { since }, ci: ci({ awaiting: 2 }) }));
  const foot = within(tile()).getByText('waiting: CI; reviews');
  expect(foot).toHaveClass('text-external');
  expect(foot).toHaveAttribute('title', 'CI: awaits a maintainer; reviews: pending');
});

test('a stopped wait offers try again, its error in the foot; a live session keeps its own foot and open', () => {
  const stopped = withWork(base(), 'I1', { stopped: true, error: 'CI failed: build' });
  expect(taskAction(task, stopped)).toBe('retry');
  show(stopped);
  expect(within(tile()).getByRole('button', { name: 'try again' })).toBeInTheDocument();
  cleanup();
  const worker: Worker = { id: 's1', status: 'working', activityId: activityIdOf('I1'), runId: 'W1' };
  const live = at({ approval: { since } }, [worker]);
  expect(taskAction(task, live)).toBe('open');
  show(live);
  expect(within(tile()).queryByText(/^waiting/)).not.toBeInTheDocument();
  expect(within(tile()).getByRole('button', { name: 'open' })).toBeInTheDocument();
});

test('a source action refused while the wait runs shows its error in the foot, not what it waits for (#1189)', () => {
  show(at({ ...passed('approval'), error: 'the board refused the move' }));
  expect(within(tile()).getByText('the board refused the move')).toBeInTheDocument();
  expect(within(tile()).queryByText(/^waiting/)).not.toBeInTheDocument();
});

test('reads in Portuguese', () => {
  setLanguage('pt');
  show(at({ ...passed('approval'), ci: ci({ done: 4, total: 6 }) }));
  expect(within(tile()).getByText('aguardando: CI · 4/6; revisões')).toHaveAttribute('title', 'CI: 4 de 6 checks concluídos, 2 ainda executando; revisões: pendente');
  cleanup();
  show(at({ approval: { since }, ...passed('ci', 'reviews') }));
  expect(within(tile()).getByText('review')).toHaveAttribute('title', 'aguardando sua aprovação');
});
