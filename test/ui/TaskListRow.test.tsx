import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TaskList } from '@/components/tasks/TaskList';
import { useDisplayOptions } from '@/hooks/use-flow-view';
import { setLanguage } from '@/i18n';
import { resetViewState } from '@/lib/view-state';
import { flatten } from '../../src/flows';
import type { ApprovalMerge, BaseOptions, Flow, Item, Stage, State, Worker } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, DELETE_ACTIVITY_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, SHUTDOWN_IDLE_DEFAULT, SIGNALS_DEFAULTS } from '../../src/types';
import { activityIdOf, withPointedWork, type WithWork } from '../fixtures/work';

// The list row's action, click and menu (#577 decisions 9, 10). Its own file: Radix's ContextMenu opens once per file under jsdom, and only
// the last test opens it.
const stage = (name: string): Stage => ({ name, from: {}, prompt: '/hive-build {url}' });
const FLOWS: Flow[] = [{ name: 'feature', stages: [stage('spec'), stage('build')], transitions: [] }];
const task = (id: string, at?: string, item: Partial<Item> = {}, extra: Partial<WithWork> = {}): WithWork => ({
  item: { itemId: `I${id}`, id, title: `Task ${id}`, body: '', url: '', ...item }, ...(at === undefined ? {} : { stage: at }), boardColumn: 'Ready', auto: true, ...extra,
});
const state = (tasks: WithWork[], workers: Worker[] = []): State => withPointedWork({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers, terminals: [], flows: FLOWS, ...flatten(FLOWS), tasks, sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [],
  workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {}, commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
function Harness({ state: s, onOpen }: { state: State; onOpen?(taskId: string): void }) {
  const display = useDisplayOptions();
  return <TaskList state={s} display={display} onOpen={onOpen} />;
}
const row = (id: string): HTMLElement => document.querySelector<HTMLElement>(`tr[data-task-id="${id}"]`)!;
const bases: BaseOptions = { hasWorktree: false, defaultRef: 'origin/main', tasks: [], local: [], remote: [] }; // what the Start dialog reads
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(String(input).endsWith('/bases') ? bases : { ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('pt'); resetViewState(); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => { resetViewState(); vi.unstubAllGlobals(); });

test('the action is filled while the task waits for you or for an approval, outline otherwise (#577 decision 9)', () => {
  const waiting: Worker = { id: 's1', status: 'waiting', activityId: activityIdOf('I1'), runId: 'W1' };
  render(<Harness state={state([task('1', 'spec'), task('2', 'spec', {}, { approval: { since: '2026-11-05T10:00:00.000Z' } }), task('3', 'spec')], [waiting])} />);
  const action = (id: string): HTMLElement => within(row(id)).getByRole('button');
  expect(['I1', 'I2', 'I3'].map((id) => [action(id).textContent, action(id).getAttribute('data-variant')])).toEqual([['abrir', 'default'], ['aprovar', 'default'], ['iniciar', 'outline']]);
});

test('iniciar on a task outside the flow opens the Start dialog with its destination block, and the press never opens the task (#577 decision 9, #580)', async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  render(<Harness state={state([task('1')])} onOpen={onOpen} />);
  await user.click(within(row('I1')).getByRole('button', { name: 'iniciar' }));
  expect(await screen.findByRole('radiogroup', { name: 'destino' })).toBeInTheDocument();
  expect(onOpen).not.toHaveBeenCalled();
});

test('a click on the row\'s free area opens the task in the details panel; the row is not draggable (#577 decision 10)', async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  render(<Harness state={state([task('1', 'spec')])} onOpen={onOpen} />);
  await user.click(within(row('I1')).getByText('spec'));
  expect(onOpen).toHaveBeenCalledWith('I1');
  expect(row('I1')).not.toHaveAttribute('draggable');
});

test('the status cell says what an external wait waits for, whose button stays, and an idle task\'s open PR in words alone (#1268)', () => {
  const since = '2026-12-20T10:00:00.000Z';
  const flows: Flow[] = [{ name: 'feature', stages: [{ name: 'wait', from: {}, action: 'wait', conditions: ['approval', 'ci'] }], transitions: [] }];
  const held = task('1', 'wait', {}, { approval: { since }, wait: { stage: 'wait', since, passed: [] }, ci: { stage: 'wait', since, reran: [], done: 4, total: 6 } });
  const base = state([held, task('2', 'wait', {}, { auto: false })]);
  const pr = { id: 'r-2', taskIds: ['I2'], sessions: [], prs: [{ url: 'https://github.com/acme/r/pull/1', state: 'open' as const }] };
  render(<Harness state={{ ...base, flows, ...flatten(flows), activityRecords: [...base.activityRecords, pr] }} />);
  const wait = within(row('I1')).getByText('aguardando CI · 4/6');
  expect(wait).toHaveClass('text-external');
  expect(wait.previousElementSibling).toHaveClass('bg-external');
  expect(within(row('I1')).getByRole('button', { name: 'abrir' })).toBeInTheDocument();
  expect(within(row('I1')).queryByRole('button', { name: 'aprovar' })).not.toBeInTheDocument();
  const open = within(row('I2')).getByText('PR aberto');
  expect(open).toHaveClass('text-external');
  expect(open.previousElementSibling).toBeNull();
});

test('a merge between its press and its end keeps the review colour and no button; waiting for checks is external with abrir, refused red (#1289)', () => {
  const prs = (second: Partial<ApprovalMerge['prs'][number]>) => [{ url: 'https://github.com/a/r/pull/1', method: 'squash' as const, head: 'a'.repeat(40), state: 'merged' as const }, { url: 'https://github.com/a/r/pull/2', method: 'merge' as const, head: 'a'.repeat(40), state: 'queued' as const, ...second }];
  const cases: [ApprovalMerge, string, string, string, boolean][] = [
    [{ state: 'running', prs: prs({}) }, 'mergeando…', 'text-review', 'bg-review', false],
    [{ state: 'running', prs: prs({ state: 'merging' }) }, 'mergeando…', 'text-review', 'bg-review', false],
    [{ state: 'running', prs: prs({ state: 'checks' }) }, 'aguardando checks', 'text-external', 'bg-external', true],
    [{ state: 'refused', prs: prs({ state: 'refused', refusal: 'conflict', base: 'main' }) }, 'merge recusado', 'text-destructive', 'bg-destructive', true],
  ];
  for (const [merge, word, text, dot, hasButton] of cases) {
    const flows: Flow[] = [{ name: 'feature', stages: [{ ...stage('spec'), approval: true, onApprove: ['merge'] }], transitions: [] }];
    const base = state([task('1', 'spec', {}, { approval: { since: '2026-12-20T10:00:00.000Z', merge } })]);
    const { unmount } = render(<Harness state={{ ...base, flows, ...flatten(flows) }} />);
    const status = within(row('I1')).getByText(word);
    expect(status).toHaveClass(text);
    expect(status.previousElementSibling).toHaveClass(dot);
    expect(within(row('I1')).queryByRole('button') !== null).toBe(hasButton);
    unmount();
  }
});
