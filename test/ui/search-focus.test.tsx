import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SearchPane } from '@/components/search/SearchPane';
import { setLanguage } from '@/i18n';
import { openSearch, setSearchPane, takeSearchFocus } from '@/lib/search-query';
import { taskOf } from './monitor-panel-harness';

// Who gets the keyboard as busca mounts (#968): the sidebar remounts it on every move of the focus, so only a request may move the DOM focus
const END = '{"done":true,"total":0,"files":0,"capped":false,"repos":[]}\n';
const fetchMock = vi.fn(async (_url: string) => new Response(END, { status: 200, headers: { 'content-type': 'application/x-ndjson' } }));

beforeEach(() => {
  setLanguage('pt');
  takeSearchFocus();
  setSearchPane({ query: { q: '', isCaseSensitive: false, isWholeWord: false, isRegex: false }, isReplaceOpen: false });
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const page = (itemId: string, hasPane = true) => (
  <>
    <input aria-label="campo" />
    {hasPane && <SearchPane key={itemId} target={taskOf(itemId)} isShown />}
  </>
);
const field = (): HTMLElement => screen.getByRole('textbox', { name: 'buscar nos arquivos' });
const other = (): HTMLElement => screen.getByRole('textbox', { name: 'campo' });
const settle = (): Promise<void> => act(async () => undefined);

test('busca mounting, or mounting again for another activity, leaves the keyboard where it is (#968)', async () => {
  const { rerender } = render(page('I1', false));
  act(() => other().focus());
  rerender(page('I1'));
  await settle();
  expect(other()).toHaveFocus();
  rerender(page('I2'));
  await settle();
  expect(other()).toHaveFocus();
});

test('openSearch focuses the field, once: the next mount does not take the keyboard again (#968)', async () => {
  const { rerender } = render(page('I1'));
  act(() => openSearch({ isReplace: false }));
  expect(field()).toHaveFocus();
  act(() => other().focus());
  act(() => openSearch({ isReplace: true })); // the same pane, asked again
  expect(field()).toHaveFocus();
  act(() => other().focus());
  rerender(page('I2'));
  await settle();
  expect(other()).toHaveFocus();
});

test('a request made before busca is there is taken as it mounts (#968)', async () => {
  const { rerender } = render(page('I1', false));
  act(() => openSearch({ isReplace: false }));
  rerender(page('I1'));
  await settle();
  expect(field()).toHaveFocus();
});

test('a request on an activity with no worktree is spent there, not kept for the next one (#968)', async () => {
  fetchMock.mockImplementationOnce(async () => new Response('{"error":"no worktree"}', { status: 404, headers: { 'content-type': 'application/json' } }));
  const { rerender } = render(page('I1'));
  expect(await screen.findByText('a atividade em foco não tem worktree.')).toBeInTheDocument();
  act(() => other().focus());
  act(() => openSearch({ isReplace: false }));
  rerender(page('I2'));
  await settle();
  expect(field()).toBeInTheDocument();
  expect(other()).toHaveFocus();
});
