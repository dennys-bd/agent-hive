import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MetaGrid } from '@/components/DetailSections';
import { setLanguage } from '@/i18n';
import type { Task } from '../../src/types';

// The PRs row's unlink (#1082), over a task holding the issue's placeholder PR in its record (#629)
const PR = 'https://github.com/a/b/pull/9';
const task: Task = { item: { itemId: 'board:1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const state = { workers: [], activities: [], activityRecords: [{ id: 'a-board:1', taskIds: ['board:1'], sessions: [], prs: [{ url: PR, state: 'open' as const }] }], tasks: [] };
const answer = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => setLanguage('en'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('each PR line has an unlink button named for its PR; confirming posts the url to the task\'s unlink route and closes (#1082)', async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => answer(200, { ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  render(<MetaGrid task={task} state={state} isActivity />);
  await user.click(screen.getByRole('button', { name: 'Unlink #9' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Unlink PR #9?' });
  expect(dialog).toHaveTextContent(`The task stops tracking ${PR}. Nothing changes on the PR itself.`);
  await user.click(within(dialog).getByRole('button', { name: 'Unlink' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([['/tasks/board%3A1/prs/unlink', 'POST', JSON.stringify({ url: PR })]]);
});

test('cancelling the unlink posts nothing (#1082)', async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn(async () => answer(200, { ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  render(<MetaGrid task={task} state={state} isActivity />);
  await user.click(screen.getByRole('button', { name: 'Unlink #9' }));
  await user.click(within(screen.getByRole('alertdialog')).getByText('cancel'));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('a refused unlink shows the route\'s words in the dialog, which stays open (#1082)', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('fetch', vi.fn(async () => answer(409, { error: 'the task holds no PR with that url' })));
  render(<MetaGrid task={task} state={state} isActivity />);
  await user.click(screen.getByRole('button', { name: 'Unlink #9' }));
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Unlink' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('the task holds no PR with that url');
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
});

test('the unlink reads in Portuguese (#1082)', async () => {
  setLanguage('pt');
  const user = userEvent.setup();
  render(<MetaGrid task={task} state={state} isActivity />);
  await user.click(screen.getByRole('button', { name: 'Desvincular #9' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Desvincular o PR #9?' });
  expect(dialog).toHaveTextContent(`A tarefa deixa de acompanhar ${PR}. Nada muda no próprio PR.`);
  expect(within(dialog).getByRole('button', { name: 'Desvincular' })).toBeInTheDocument();
});
