import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Flow } from '@/components/Flow';
import { taskAction } from '@/components/FlowTask';
import { setLanguage } from '@/i18n';
import type { Activity, Stage, State, StageCi, Task, Worker } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, DELETE_ACTIVITY_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIGNALS_DEFAULTS } from '../../src/types';
import { activityIdOf, withWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';
import { firstFlow } from './flow-of.js';

// The wait stage's conditions line, foot and button on the task card (#1189).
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
const items = (): HTMLElement[] => within(within(tile()).getByRole('list')).getAllByRole('listitem');
const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('en'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test('lists the stage\'s conditions in order: passed with a check mark in the working colour, a pending approval in the approval colour, CI running as n/m muted, each labelled and titled with its state', () => {
  show(at({ approval: { since }, wait: { stage: 'wait', since, passed: ['reviews'] }, ci: ci({ done: 4, total: 6 }) }));
  const [approval, ciItem, reviews] = items();
  expect(within(tile()).getByRole('list', { name: 'wait conditions' })).toBeInTheDocument();
  expect([approval, ciItem, reviews].map((i) => i.textContent)).toEqual(['approval', 'CI 4/6', '✓ reviews']);
  expect(approval).toHaveClass('text-approval');
  expect(approval).toHaveAttribute('aria-label', 'approval: waiting for you');
  expect(ciItem).toHaveClass('text-muted-foreground');
  expect(ciItem).toHaveAttribute('aria-label', 'CI: 4 of 6 checks done, 2 still running');
  expect(ciItem).toHaveAttribute('title', 'CI: 4 of 6 checks done, 2 still running');
  expect(reviews).toHaveClass('text-working');
  expect(reviews).toHaveAttribute('aria-label', 'reviews: passed');
});

test('passed wins over any CI state; CI with no re-run reads CI failed in destructive; CI awaiting a maintainer or a PR reads CI muted with the reason; anything else pending is muted', () => {
  show(at({ wait: { stage: 'wait', since, passed: ['approval', 'ci'] }, ci: ci({ noRerun: true }) }));
  expect(items().map((i) => i.textContent)).toEqual(['✓ approval', '✓ CI', 'reviews']);
  expect(items()[2]).toHaveAttribute('aria-label', 'reviews: pending');
  cleanup();
  show(at({ ci: ci({ noRerun: true }) }));
  expect(items()[1]).toHaveClass('text-destructive');
  expect(items()[1]).toHaveTextContent('CI failed');
  cleanup();
  show(at({ ci: ci({ awaiting: 2 }) }));
  expect(items()[1]).toHaveTextContent(/^CI$/);
  expect(items()[1]).toHaveAttribute('aria-label', 'CI: awaits a maintainer');
  cleanup();
  show(at({ ci: ci({ waitingPr: true }) }));
  expect(items()[1]).toHaveAttribute('aria-label', 'CI: waiting for the PR');
});

test('a pending approval is your turn with an approve button that posts to the activity\'s approve route, even while CI runs', async () => {
  const user = userEvent.setup();
  show(at({ approval: { since }, ci: ci({ done: 1, total: 3 }) }));
  const yourTurn = within(tile()).getByText('your turn');
  expect(yourTurn).toHaveClass('text-approval');
  expect(yourTurn).toHaveAttribute('title', 'awaiting your approval');
  await user.click(within(tile()).getByRole('button', { name: 'approve' }));
  expect(fetchMock.mock.calls[0]?.[0]).toBe(`/activities/${activityIdOf('I1')}/approve`);
});

test('a pending approval under an open PR is your turn in the review colour, titled awaiting review, with the approve button (#1228)', () => {
  show(at({ approval: { since } }, [], [{ url: 'https://github.com/acme/r/pull/2', state: 'open' }]));
  const yourTurn = within(tile()).getByText('your turn');
  expect(yourTurn).toHaveClass('text-review');
  expect(yourTurn).toHaveAttribute('title', 'awaiting review');
  expect(within(tile()).getByRole('button', { name: 'approve' })).toBeInTheDocument();
});

test('an approval passed with CI running reads waiting, titled with what it holds for; abrir opens the details; the open PR makes it review-coloured', async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  const state = at({ wait: { stage: 'wait', since, passed: ['approval'] }, ci: ci({ done: 4, total: 6 }) });
  const { rerender } = render(<Flow state={state} flow={firstFlow(state)} onOpen={onOpen} />);
  const foot = within(tile()).getByText('waiting');
  expect(foot).toHaveAttribute('title', 'waiting for CI and reviews');
  expect(foot).toHaveClass('text-working');
  await user.click(within(tile()).getByRole('button', { name: 'open' }));
  expect(onOpen).toHaveBeenCalledWith('I1');
  const reviewed = at({ wait: { stage: 'wait', since, passed: ['approval'] } }, [], [{ url: 'https://github.com/acme/r/pull/2', state: 'open' }]);
  rerender(<Flow state={reviewed} flow={firstFlow(reviewed)} onOpen={onOpen} />);
  expect(within(tile()).getByText('waiting')).toHaveClass('text-review');
});

test('a stopped wait offers try again and no conditions line, its error in the foot; a live session keeps its own foot and open; a task outside a wait has no list', async () => {
  const stopped = withWork(base(), 'I1', { stopped: true, error: 'CI failed: build' });
  expect(taskAction(task, stopped)).toBe('retry');
  show(stopped);
  expect(within(tile()).queryByRole('list')).not.toBeInTheDocument();
  expect(within(tile()).getByRole('button', { name: 'try again' })).toBeInTheDocument();
  cleanup();
  const worker: Worker = { id: 's1', status: 'working', activityId: activityIdOf('I1'), runId: 'W1' };
  const live = at({ approval: { since } }, [worker]);
  expect(taskAction(task, live)).toBe('open');
  show(live);
  expect(within(tile()).queryByText('your turn')).not.toBeInTheDocument();
  expect(within(tile()).getByRole('button', { name: 'open' })).toBeInTheDocument();
  cleanup();
  show(withWork({ ...base(), tasks: [{ ...task, stage: 'dev', boardColumn: 'Ready' }] }, 'I1', {}));
  expect(within(tile()).queryByRole('list')).not.toBeInTheDocument();
});

test('a source action refused while the wait runs shows its error in the foot, not waiting; the conditions stay (#1189)', () => {
  show(at({ wait: { stage: 'wait', since, passed: ['approval'] }, error: 'the board refused the move' }));
  expect(within(tile()).getByText('the board refused the move')).toBeInTheDocument();
  expect(within(tile()).queryByText('waiting')).not.toBeInTheDocument();
  expect(items()).toHaveLength(3);
});

test('reads in Portuguese', () => {
  setLanguage('pt');
  show(at({ wait: { stage: 'wait', since, passed: ['approval'] }, ci: ci({ done: 4, total: 6 }) }));
  expect(screen.getByRole('list', { name: 'condições da espera' })).toBeInTheDocument();
  expect(items().map((i) => i.getAttribute('aria-label'))).toEqual(['aprovação: passou', 'CI: 4 de 6 checks concluídos, 2 ainda executando', 'revisões: pendente']);
  expect(within(tile()).getByText('aguardando')).toHaveAttribute('title', 'aguardando CI e revisões');
  cleanup();
  show(at({ approval: { since } }));
  expect(within(tile()).getByText('sua vez')).toHaveAttribute('title', 'aguardando sua aprovação');
});
