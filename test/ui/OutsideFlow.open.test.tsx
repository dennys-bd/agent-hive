import { fireEvent, render, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { OutsideFlow } from '@/components/tasks/OutsideFlow';
import { setLanguage } from '@/i18n';
import { DISPLAY_DEFAULTS } from '@/lib/flow-view';
import type { Session, State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { withPointedWork, type WithWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';

// #1393: abrir on a card outside the flow brings back its latest session while none runs, and the O key does the same
const session = (n: number, lastUsedAt: string, extra: Partial<Session> = {}): Session =>
  ({ id: `${n}${n}${n}${n}${n}${n}${n}${n}-0000-4000-8000-000000000000`, startedAt: '2026-12-01T10:00:00.000Z', stages: [], agent: 'claude', lastUsedAt, ...extra });
const NEWEST = session(1, '2026-12-03T10:00:00.000Z');
const OLDER = session(2, '2026-12-02T10:00:00.000Z');
const IN_REPO = session(3, '2026-12-04T10:00:00.000Z', { repo: true });
const state = (sessions: Session[], extra: Partial<WithWork> = {}): State => {
  const task: WithWork = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, boardColumn: 'Ready', auto: false, branch: 'hive/1-task-1', ...extra };
  const made = withPointedWork<State>({
    signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], ...flowed([{ name: 'dev', from: { board: ['Ready'] }, prompt: 'x' }], []), tasks: [task], sourceOrder: [], localCount: 0,
    benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {},
    commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
  });
  return { ...made, activityRecords: made.activityRecords.map((r) => ({ ...r, sessions })) };
};
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
const opened = (): string[] => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.endsWith('/open'));
const show = (s: State) => {
  const onOpen = vi.fn();
  const { unmount } = render(<OutsideFlow state={s} display={{ options: DISPLAY_DEFAULTS, set: vi.fn() }} onOpen={onOpen} />);
  return { onOpen, unmount };
};
const card = (): HTMLElement => document.querySelector<HTMLElement>('[data-task-id="I1"]')!;
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

test('abrir resumes the session used last, not the one saved last; O does the same (#1393)', async () => {
  const s = state([NEWEST, OLDER, IN_REPO]);
  const { onOpen } = show(s);
  const url = `/activities/${encodeURIComponent(s.activities[0].id)}/sessions/${NEWEST.id}/open`;
  await userEvent.setup().click(within(card()).getByRole('button', { name: 'abrir' }));
  await waitFor(() => expect(opened()).toEqual([url]));
  fireEvent.keyDown(card(), { key: 'o', code: 'KeyO' });
  await waitFor(() => expect(opened()).toEqual([url, url]));
  expect(onOpen).not.toHaveBeenCalled();
});

test('with no session to resume, or its worktree gone, abrir and O open the details (#1393)', async () => {
  for (const s of [state([]), state([IN_REPO]), state([NEWEST], { worktree: '/w', worktreeGone: true })]) {
    const { onOpen, unmount } = show(s);
    await userEvent.setup().click(within(card()).getByRole('button', { name: 'abrir' }));
    fireEvent.keyDown(card(), { key: 'o', code: 'KeyO' });
    expect(onOpen.mock.calls).toEqual([['I1'], ['I1']]);
    expect(opened()).toEqual([]);
    unmount();
  }
});
