import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DeleteTaskDialog } from '@/components/DeleteTaskDialog';
import { setLanguage } from '@/i18n';
import { OpenSettingsContext } from '@/lib/open-settings';
import { initialState } from '../../src/orchestrator';
import type { Item, State, Task } from '../../src/types';
import { withWork } from '../fixtures/work';

// #1392: excluir tarefa… on a source's task: what goes, and whether the polls may bring it back
const SOURCE_TEXT = 'excluir esta tarefa do Hive? A worktree, a branch, as sessões e o histórico dela vão junto. Nada muda na source.';
const CHILDREN = 'As tarefas filhas ficam no Hive e podem perder o workspace que herdam dela.';
const task = (extra: Partial<Task> = {}, item: Partial<Item> = {}): Task =>
  ({ item: { itemId: 'board:I1', id: '458', title: 'The center', body: '', url: 'https://github.com/acme/r/issues/458', source: 'board', ...item }, boardColumn: 'Ready', auto: true, ...extra });
const state = (tasks: Task[], extra: Partial<State> = {}): State => ({ ...initialState(0), tasks, ...extra });
const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
const openSettings = vi.fn();
const onClose = vi.fn();
const show = (t: Task, s: State = state([t]), hasSettings = true) =>
  render(<OpenSettingsContext.Provider value={hasSettings ? openSettings : undefined}><DeleteTaskDialog task={t} state={s} onClose={onClose} /></OpenSettingsContext.Provider>);
const dialog = (): HTMLElement => screen.getByRole('alertdialog', { name: 'Excluir tarefa' });
const keep = (): HTMLElement => screen.getByRole('checkbox', { name: 'manter fora do Hive' });
const way = (): HTMLElement => screen.getByRole('button', { name: 'configuração › sources › board' });
const posted = (): [string, unknown][] => fetchMock.mock.calls.map(([url, init]) => [String(url), init?.body === undefined ? undefined : JSON.parse(String(init.body))]);

beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); for (const mock of [fetchMock, openSettings, onClose]) mock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

test('on a source\'s task: its name, what goes, the checkbox on by default, and the post carries what it shows', async () => {
  const user = userEvent.setup();
  const { unmount } = show(task());
  expect(dialog()).toHaveTextContent('#458 The center');
  expect(dialog()).toHaveTextContent(SOURCE_TEXT);
  expect(screen.queryByText(CHILDREN)).not.toBeInTheDocument();
  expect(keep()).toBeChecked();
  expect(keep()).toHaveAccessibleDescription('desmarcado, ela volta como nova no próximo poll se a source ainda a listar');
  expect(dialog()).toHaveTextContent('para colocar de volta: configuração › sources › board');
  await user.click(screen.getByRole('button', { name: 'excluir' }));
  expect(posted()).toEqual([['/tasks/board%3AI1/close', { keepOut: true }]]);
  unmount();
  show(task());
  await user.click(keep());
  await user.click(screen.getByRole('button', { name: 'excluir' }));
  expect(posted().at(-1)).toEqual(['/tasks/board%3AI1/close', { keepOut: false }]);
});

test('the checkbox starts from the setting each time the dialog opens, whatever it was left at', async () => {
  const user = userEvent.setup();
  const off = state([task()], { keepDeletedOut: false });
  const { unmount } = show(task(), off);
  expect(keep()).not.toBeChecked();
  await user.click(keep());
  unmount();
  show(task(), off);
  expect(keep()).not.toBeChecked();
});

test('Space toggles the checkbox and Enter on it confirms', async () => {
  const user = userEvent.setup();
  show(task());
  keep().focus();
  await user.keyboard(' ');
  expect(keep()).not.toBeChecked();
  await user.keyboard('{Enter}');
  expect(posted()).toEqual([['/tasks/board%3AI1/close', { keepOut: false }]]);
});

test.each(['click', 'Enter'])('the way back on %s closes the dialog, opens the source\'s kept-out card and deletes nothing', async (how) => {
  const user = userEvent.setup();
  show(task());
  if (how === 'click') await user.click(way());
  else { way().focus(); await user.keyboard('{Enter}'); }
  expect(openSettings.mock.calls).toEqual([[{ section: 'flow', source: 'board', keptOut: true }]]);
  expect(onClose).toHaveBeenCalled();
  expect(posted()).toEqual([]);
});

test('with no Settings in the window the way back is plain text', () => {
  show(task(), undefined, false);
  expect(dialog()).toHaveTextContent('para colocar de volta: configuração › sources › board');
  expect(screen.queryByRole('button', { name: /configuração/ })).not.toBeInTheDocument();
});

test('a local activity\'s text says the checkout stays', () => {
  const t = task();
  show(t, withWork(state([t]), 'board:I1', { worktree: '/repo', local: true }));
  expect(dialog()).toHaveTextContent('excluir esta tarefa do Hive? As sessões e o histórico dela vão junto. O seu checkout e a branch dele ficam, e nada muda na source.');
});

test('the children line shows only for children that are tasks in the Hive', () => {
  const epic = task({}, { children: ['board:I2'] });
  const { unmount } = show(epic);
  expect(screen.queryByText(CHILDREN)).not.toBeInTheDocument();
  unmount();
  show(epic, state([epic, task({}, { itemId: 'board:I2', id: '459', parent: 'board:I1' })]));
  expect(screen.getByText(CHILDREN)).toBeInTheDocument();
});

test('a gone task has the source text and no checkbox; a created one keeps its confirm word for word; both post no body', async () => {
  const user = userEvent.setup();
  const { unmount } = show(task({ outOfListing: 'gone' }));
  expect(dialog()).toHaveTextContent(SOURCE_TEXT);
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(dialog()).not.toHaveTextContent('para colocar de volta');
  await user.click(screen.getByRole('button', { name: 'excluir' }));
  unmount();
  show(task({ created: true }, { itemId: 'local:1', id: 'HIVE-1', source: undefined }));
  expect(dialog()).toHaveTextContent('excluir esta tarefa? Ela sai do Hive de vez, e a worktree e a branch dela vão junto.');
  expect(dialog()).not.toHaveTextContent('HIVE-1');
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'excluir' }));
  expect(posted()).toEqual([['/tasks/board%3AI1/close', undefined], ['/tasks/local%3A1/close', undefined]]);
});

test('in English', () => {
  setLanguage('en');
  show(task());
  const box = screen.getByRole('alertdialog', { name: 'Delete task' });
  expect(box).toHaveTextContent('delete this task from the Hive? Its worktree, branch, sessions and history go with it. Nothing changes on its source.');
  expect(screen.getByRole('checkbox', { name: 'keep it out of the Hive' })).toBeChecked();
  expect(box).toHaveTextContent('to put it back: settings › sources › board');
});
