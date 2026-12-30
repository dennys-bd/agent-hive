import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { KeptOutGroup } from '@/components/settings/KeptOutGroup';
import { Toaster } from '@/components/ui/sonner';
import { setLanguage } from '@/i18n';
import { toast } from '@/lib/toast';
import { initialState } from '../../src/orchestrator';
import type { State, TreeMember } from '../../src/types';

// #1392: Settings › flow › a source: its tasks kept out, the last deleted first
const SOURCE = { id: 'row-1', savedName: 'board' };
const state = (ids: number[], members: TreeMember[] = []): State =>
  ({ ...initialState(0), keptOut: { board: ids.map((n) => ({ itemId: `board:I${n}`, id: String(n) })) }, trees: { board: { members, children: {} } } });
const member: TreeMember = { itemId: 'board:I2', id: '2', title: 'Sort the list', url: 'https://github.com/acme/r/issues/2', closed: false, reason: 'keptOut' };
const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => reply(200, { ok: true }));
const card = () => within(screen.getByRole('region', { name: 'tarefas mantidas fora' }));
const back = (id: number): HTMLElement => card().getByRole('button', { name: `deixar #${id} voltar` });
const shown = (): string[] => card().getAllByRole('listitem').map((li) => li.textContent ?? '');

beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset(); fetchMock.mockImplementation(async () => reply(200, { ok: true })); });
afterEach(() => { act(() => { toast.dismiss(); }); vi.unstubAllGlobals(); });

test('a row shows the id, and the title as a link only when the tree knows it', () => {
  render(<KeptOutGroup source={SOURCE} state={state([3, 2], [member])} />);
  expect(card().getByText('excluídas do Hive · os polls não as trazem')).toBeInTheDocument();
  expect(shown()).toEqual(['#3deixar voltar', '#2Sort the listdeixar voltar']);
  const link = card().getByRole('link', { name: 'Sort the list' });
  expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual(['https://github.com/acme/r/issues/2', '_blank', 'noreferrer']);
  expect(link).toHaveClass('text-review');
});

test('an empty list shows one line; a source not saved yet has no card', () => {
  const { rerender, container } = render(<KeptOutGroup source={SOURCE} state={initialState(0)} />);
  expect(card().getByText('nenhuma tarefa mantida fora')).toBeInTheDocument();
  expect(card().queryByRole('list')).not.toBeInTheDocument();
  rerender(<KeptOutGroup source={{ id: 'row-2', savedName: '' }} state={initialState(0)} />);
  expect(container).toBeEmptyDOMElement();
});

test('past eight, "mostrar todas" opens the rest in place and focuses the first it reveals', async () => {
  const user = userEvent.setup();
  render(<KeptOutGroup source={SOURCE} state={state([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])} />);
  expect(card().queryByRole('button', { name: 'deixar #2 voltar' })).not.toBeInTheDocument();
  await user.click(card().getByRole('button', { name: 'mostrar todas · 10' }));
  expect(back(2)).toHaveFocus();
  expect(back(1)).toBeInTheDocument();
  expect(card().queryByRole('button', { name: /^mostrar todas/ })).not.toBeInTheDocument();
});

test('letting one back in deletes its entry; once the state drops the row, the line says when it returns and the focus goes to the next, or to the title', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<KeptOutGroup source={SOURCE} state={state([3, 2])} />);
  await user.click(back(3));
  expect(fetchMock).toHaveBeenCalledWith('/sources/board/kept-out/board%3AI3', expect.objectContaining({ method: 'DELETE' }));
  expect(back(3)).toBeInTheDocument();
  expect(card().getByRole('status')).toBeEmptyDOMElement();
  rerender(<KeptOutGroup source={SOURCE} state={state([2])} />);
  expect(card().getByRole('status')).toHaveTextContent('#3 volta no próximo poll, se a source ainda a listar');
  expect(back(2)).toHaveFocus();
  await user.click(back(2));
  rerender(<KeptOutGroup source={SOURCE} state={state([])} />);
  expect(card().getByRole('heading', { name: 'tarefas mantidas fora' })).toHaveFocus();
});

test('a failed call keeps the row and toasts why, never the server\'s words', async () => {
  const user = userEvent.setup();
  fetchMock.mockImplementation(async () => reply(500, { error: 'boom' }));
  render(<><Toaster /><KeptOutGroup source={SOURCE} state={state([3])} /></>);
  await user.click(back(3));
  expect(await screen.findByText('não foi possível deixar #3 voltar')).toBeInTheDocument();
  expect(screen.queryByText('boom')).not.toBeInTheDocument();
  expect(back(3)).toBeInTheDocument();
  await user.click(back(3));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2)); // it can be tried again
});
