import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useFinishTask } from '@/components/FinishTask';
import { DROPDOWN_KIT, type MenuKit } from '@/components/menu-kit';
import { setLanguage } from '@/i18n';
import { toast } from '@/lib/toast';
import type { FlowEnd, SourceAction, State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { withPointedWork, type WithWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

// #1393: finish's item and confirm, the item rendered as a plain button: the menus are in FinishTask.menus.test.tsx and TaskMenu.outside.test.tsx
const KIT: MenuKit = { ...DROPDOWN_KIT, Item: ({ disabled, onSelect, children }: { disabled?: boolean; onSelect?(e: Event): void; children?: ReactNode }) => <button type="button" disabled={disabled} onClick={(e) => onSelect?.(e.nativeEvent)}>{children}</button> };
const URL_1 = 'https://github.com/acme/r/issues/1';
const task = (extra: Partial<WithWork> = {}): WithWork => ({ item: { itemId: 'board:I1', id: '1', title: 'Task 1', body: '', url: URL_1, source: 'board' }, boardColumn: 'Ready', auto: false, ...extra });
const state = (one: WithWork, end: FlowEnd): State => withPointedWork({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], ...flowed([{ name: 'dev', from: { board: ['Ready'] }, prompt: 'x' }], []), tasks: [one], sourceOrder: [], localCount: 0, end,
  benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [], workspaces: ['hive'], sourceWorkspaces: {}, workspaceColors: {}, workspaceMachines: {},
  commands: {}, trees: {}, syncs: {}, deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT,
});
const ends = (board: SourceAction[], deleteActivity = false): FlowEnd => ({ sources: { board }, deleteActivity });
const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let rows: () => Promise<Response>;
let finish: () => Promise<Response>;
const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => (String(input).startsWith('/activities/worktrees') ? rows() : finish()));
beforeEach(() => { setLanguage('en'); rows = async () => reply([]); finish = async () => reply({ removed: true }); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); vi.mocked(toast.error).mockClear(); });
afterEach(() => vi.unstubAllGlobals());

function Harness({ s }: { s: State }) {
  const { item, dialog } = useFinishTask(s.tasks[0], s, KIT);
  return <>{item}{dialog}</>;
}
const open = async (s: State) => {
  const view = render(<Harness s={s} />);
  await userEvent.setup().click(screen.getByRole('button', { name: 'finish…' }));
  return { ...view, dialog: screen.getByRole('alertdialog', { name: 'Finish the task' }) };
};

test('absent on a task in a flow; there again once its end failed; disabled with the reason on its second line (#1393)', () => {
  const none = render(<Harness s={state(task({ stage: 'dev' }), ends([]))} />);
  expect(none.container).toBeEmptyDOMElement();
  none.unmount();
  const failed = render(<Harness s={state(task({ stage: 'dev', ending: '["dev","done",null]' }), ends([]))} />);
  expect(screen.getByRole('button', { name: 'finish…' })).toBeEnabled();
  failed.unmount();
  for (const [extra, reason] of [
    [{ leaving: true }, 'an action on its source is under way'], [{ workerId: 'w1', branch: 'b' }, 'a worker or session is running on this task'],
    [{ deleting: true, branch: 'b' }, 'the activity is already being deleted'], [{ setup: { consoleId: 'c1', rows: [] }, branch: 'b' }, 'its worktree is being set up'],
  ] as [Partial<WithWork>, string][]) {
    const { unmount } = render(<Harness s={state(task(extra), ends([]))} />);
    const button = screen.getByRole('button');
    expect(button).toBeDisabled();
    expect(within(button).getByText(reason)).toHaveClass('text-muted-foreground', 'text-xs');
    unmount();
  }
});

test('a source\'s task: its actions by label; the warning only while no action takes the item off the source (#1393)', async () => {
  const leaving = await open(state(task(), ends([{ type: 'close' }, { type: 'archive' }])));
  expect(leaving.dialog).toHaveTextContent('on board: close, archive');
  expect(leaving.dialog).not.toHaveTextContent('comes back');
  leaving.unmount();
  const closing = await open(state(task(), ends([{ type: 'close' }])));
  expect(closing.dialog).toHaveTextContent('it comes back as a new task if board still lists it');
  closing.unmount();
  const nothing = await open(state(task(), ends([])));
  expect(nothing.dialog).toHaveTextContent('nothing is written to board');
  expect(nothing.dialog).toHaveTextContent('it comes back as a new task');
  expect(nothing.dialog).not.toHaveTextContent('worktree');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('a hive task is marked done, a gone one only leaves; neither warns that it comes back (#1393)', async () => {
  const hive = await open(state(task({ item: { itemId: 'local:1', id: 'HIVE-1', title: 'T', body: '', url: '' }, created: true }), ends([])));
  expect(hive.dialog).toHaveTextContent('the task is marked done and leaves the Hive');
  expect(hive.dialog).not.toHaveTextContent('comes back');
  hive.unmount();
  const gone = await open(state(task({ outOfListing: 'gone' }), ends([{ type: 'archive' }])));
  expect(gone.dialog).toHaveTextContent('its source no longer has it: it only leaves the Hive');
  expect(gone.dialog).not.toHaveTextContent('archive');
});

test('with a worktree: what is deleted or that it stays, the uncommitted files, the nested repos and the open PRs (#1393)', async () => {
  let answer = (): void => {}; // held, so the checking line is read before the rows answer
  const held = new Promise<void>((resolve) => { answer = resolve; });
  rows = async () => { await held; return reply([{ itemId: 'board:I1', changed: 3, ahead: 1, nested: [{ path: 'docs', uncommitted: 2 }, { path: 'wiki', uncommitted: 0 }] }]); };
  const worked = task({ worktree: '/w', branch: 'hive/1' });
  const withPrs = (s: State): State => ({ ...s, activityRecords: s.activityRecords.map((r) => ({ ...r, prs: [{ url: 'https://github.com/acme/r/pull/7', state: 'open' as const }, { url: 'https://github.com/acme/r/pull/6', state: 'merged' as const }] })) });
  const { dialog, unmount } = await open(withPrs(state(worked, ends([{ type: 'archive' }], true))));
  expect(dialog).toHaveTextContent('checking for uncommitted work…');
  expect(within(dialog).getByRole('button', { name: 'finish' })).toBeEnabled();
  answer();
  await waitFor(() => expect(dialog).toHaveTextContent('uncommitted files: 3'));
  expect(dialog).toHaveTextContent('uncommitted files in docs: 2');
  expect(dialog).not.toHaveTextContent('wiki');
  expect(dialog).toHaveTextContent('its worktree');
  expect(dialog).toHaveTextContent('its local branch');
  expect(dialog).toHaveTextContent('open PR: r#7');
  expect(dialog).not.toHaveTextContent('r#6');
  expect(fetchMock).toHaveBeenCalledWith('/activities/worktrees?task=board%3AI1');
  unmount();
  rows = async () => reply({ error: 'x' }, 500);
  const kept = await open(state(worked, ends([{ type: 'archive' }])));
  expect(kept.dialog).toHaveTextContent('its worktree and its branch stay on disk');
  await waitFor(() => expect(kept.dialog).toHaveTextContent('could not check for uncommitted work'));
});

test('finish posts the route; a refusal by git opens the force popup under finish\'s title, and force posts again; a failure toasts (#660, #1393)', async () => {
  finish = async () => reply({ removed: false, refused: { reason: 'dirty', path: '/w', files: ' M a.ts' } });
  const user = userEvent.setup();
  const { dialog } = await open(state(task({ worktree: '/w' }), ends([], true)));
  await user.click(within(dialog).getByRole('button', { name: 'finish' }));
  const popup = await screen.findByRole('alertdialog', { name: 'Finish the task' });
  await waitFor(() => expect(popup).toHaveTextContent('has changes that are not committed'));
  finish = async () => reply({ error: 'unexpected' }, 500);
  await user.click(within(popup).getByRole('button', { name: 'force' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('could not finish the task'));
  const posts = fetchMock.mock.calls.filter(([url]) => String(url) === '/tasks/board%3AI1/finish').map(([, init]) => init?.body);
  expect(posts.at(-1)).toBe(JSON.stringify({ force: true }));
  expect(posts).toHaveLength(2);
});
