import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { MonitorSide } from '@/components/monitor/MonitorSide';
import { FileOpenerContext, type OpenFile } from '@/components/terminal-tabs';
import type { Activity } from '@/lib/activities';
import { focusPanel, followFocus, readMonitorFocus, setPanelsInView } from '@/lib/monitor-focus';
import { openSearch, setSearchPane, takeSearchFocus } from '@/lib/search-query';
import { resetViewState } from '@/lib/view-state';
import { answer, grid, liveTask, localOf, measure, pin, press, S1, S2, setUpPanels, SLOT, tearDownPanels, typedInto } from './monitor-panel-harness';

vi.mock('@xterm/xterm', async () => ({ Terminal: (await import('./xterm-fakes')).FocusTerminal }));
vi.mock('@xterm/addon-fit', async () => ({ FitAddon: (await import('./xterm-fakes')).FakeFitAddon }));
vi.mock('@xterm/addon-search', async () => ({ SearchAddon: (await import('./xterm-fakes')).FakeSearchAddon }));

// The monitor's right sidebar (#968): the activity sidebar of whichever panel has the focus
const ACTIVITIES = [liveTask('I1', 'W1', S1), liveTask('I2', 'W2', S2), localOf()];
const FILE_OF: Record<string, string> = { 'a-I1': 'one.txt', 'a-I2': 'two.txt', 'local:hive': 'readme.txt' };
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const treeOf = (id: string) => ({ root: `/w/${id}`, branch: `branch-${id}`, files: [FILE_OF[id]], marks: { [FILE_OF[id]]: 'M' }, folders: [], ignored: { files: [], folders: [] } });
const foundIn = (id: string): string => [
  { file: FILE_OF[id], repo: '', matches: [{ line: 12, text: 'the port', spans: [[4, 8]] }] }, { done: true, total: 1, files: 1, capped: false, repos: [] },
].map((line) => `${JSON.stringify(line)}\n`).join('');
const fetchMock = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
  const [, id = '', route = ''] = /^\/activities\/([^/]+)\/([^?]+)/.exec(input) ?? [];
  if (route === 'tree' && init?.method === undefined) return json(treeOf(decodeURIComponent(id)));
  if (route === 'search') return new Response(foundIn(decodeURIComponent(id)), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  return input === '/workspaces/branches' ? json([]) : json({ ok: true });
});
const requests = (part: string): string[] => fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`).filter((line) => line.includes(part));

const openFile = vi.fn<OpenFile>(() => true);
const side = (props: Partial<MonitorSlotProps> = {}) => (
  <FileOpenerContext.Provider value={openFile}>
    <MonitorSide isShown activities={ACTIVITIES} sideTab="files" {...SLOT} isSideOpen {...props} />
  </FileOpenerContext.Provider>
);
const region = (): HTMLElement => screen.getByRole('region', { name: 'Monitor' });
const focusOn = (key: string): void => act(() => focusPanel(key));
const inView = (...keys: string[]): void => act(() => setPanelsInView(keys));
const withQuery = (q: string): void => act(() => setSearchPane({ query: { q, isCaseSensitive: false, isWholeWord: false, isRegex: false } }));
const settle = (): Promise<void> => act(async () => undefined);

beforeEach(() => {
  resetViewState();
  setUpPanels();
  takeSearchFocus();
  setSearchPane({ query: { q: '', isCaseSensitive: false, isWholeWord: false, isRegex: false }, isReplaceOpen: false });
  fetchMock.mockClear();
  openFile.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(tearDownPanels);

test('arquivos names the focused panel\'s activity, with its branch, its tree and marks, and the watch\'s lease; a focus move takes them to the other one (#968)', async () => {
  inView('I1', 'I2');
  render(side());
  expect(await screen.findByTitle('one.txt')).toHaveTextContent('one.txtM, modificado');
  expect(screen.getByTitle('do painel em foco · #1 Task 1')).toBeInTheDocument();
  expect(screen.getByText('branch-a-I1')).toBeInTheDocument();
  expect(requests('/tree/watch')).toEqual(['POST /activities/a-I1/tree/watch']);
  focusOn('I2');
  expect(await screen.findByTitle('two.txt')).toBeInTheDocument();
  expect(screen.queryByTitle('one.txt')).not.toBeInTheDocument();
  expect(screen.getByTitle('do painel em foco · #2 Task 2')).toBeInTheDocument();
  expect(requests('DELETE /activities/a-I1/tree/watch/')).toHaveLength(1);
  expect(requests('POST /activities/a-I2/tree/watch')).toHaveLength(1);
});

test('a local activity is named with its workspace (#968)', async () => {
  inView('local/hive');
  render(side());
  expect(await screen.findByTitle('do painel em foco · local · hive')).toBeInTheDocument();
});

test('a closed side is empty: it holds no lease and searches nothing, and closing an open one releases the lease (#968)', async () => {
  inView('I1');
  withQuery('port');
  const { rerender } = render(side({ isSideOpen: false }));
  rerender(side({ isSideOpen: false, sideTab: 'search' }));
  await settle();
  expect(region()).toBeEmptyDOMElement();
  expect(requests('/activities/')).toEqual([]);
  rerender(side());
  await screen.findByTitle('one.txt');
  rerender(side({ isSideOpen: false }));
  expect(region()).toBeEmptyDOMElement();
  expect(requests('DELETE /activities/a-I1/tree/watch/')).toHaveLength(1);
});

test('busca searches the focused panel\'s worktree, and a file\'s click and a result\'s open in that activity (#968)', async () => {
  const user = userEvent.setup();
  inView('I1', 'I2');
  const { rerender } = render(side());
  await user.click(await screen.findByTitle('one.txt'));
  expect(openFile).toHaveBeenLastCalledWith('I1', 'one.txt');
  withQuery('port');
  rerender(side({ sideTab: 'search' }));
  expect(screen.getByTitle('do painel em foco · #1 Task 1')).toBeInTheDocument();
  expect(await screen.findByRole('treeitem', { name: /one\.txt/ })).toBeInTheDocument();
  focusOn('I2');
  expect(screen.queryByRole('treeitem', { name: /one\.txt/ })).not.toBeInTheDocument(); // not a moment of the other worktree's results
  expect(await screen.findByRole('treeitem', { name: /two\.txt/ })).toBeInTheDocument();
  await user.click(screen.getByRole('treeitem', { name: /^12 / }));
  expect(openFile).toHaveBeenLastCalledWith('I2', 'two.txt', { line: 12, col: 5 });
});

test('detalhes follows the focus too, and says whose it is without a name, since the title follows (#968)', () => {
  inView('I1', 'I2');
  render(side({ sideTab: 'details' }));
  expect(screen.getByTitle('do painel em foco')).toBeInTheDocument();
  expect(screen.getByText('#1 Task 1')).toBeInTheDocument();
  focusOn('I2');
  expect(screen.getByText('#2 Task 2')).toBeInTheDocument();
  expect(screen.queryByText('#1 Task 1')).not.toBeInTheDocument();
});

test('with no panel focused each tab says so, and a request for the field made then is not kept for the panel that appears (#968)', async () => {
  const { rerender } = render(side());
  for (const sideTab of ['files', 'details', 'search'] as const) {
    rerender(side({ sideTab }));
    expect(region()).toHaveTextContent('nenhum painel em foco');
  }
  act(() => openSearch({ isReplace: false }));
  inView('I1');
  await settle();
  expect(within(region()).getByRole('textbox', { name: 'buscar nos arquivos' })).not.toHaveFocus();
});

test('with busca open, a panel focused by the user has the keyboard, and ⌘⇧F\'s request brings it to the field (#968)', async () => {
  pin('I1', 'I2');
  withQuery('port');
  render(<>{grid(ACTIVITIES)}{side({ sideTab: 'search' })}</>);
  measure();
  answer('W1');
  answer('W2');
  focusOn('I2');
  await waitFor(() => expect(requests('/activities/a-I2/search')).not.toEqual([]));
  press('x');
  expect(typedInto('W2')).toEqual(['x']);
  act(() => openSearch({ isReplace: false }));
  expect(within(region()).getByRole('textbox', { name: 'buscar nos arquivos' })).toHaveFocus();
});

const field = (): HTMLInputElement => screen.getByRole('textbox', { name: 'buscar nos arquivos' });

test('a panel that leaves the grid by itself while the user types a query hands the keyboard to the next side\'s field, with the query (#968)', async () => {
  inView('I1', 'I2');
  render(side({ sideTab: 'search' }));
  await userEvent.type(field(), 'po');
  const left = field();
  inView('I2');
  await settle();
  expect(left).not.toBeInTheDocument();
  expect(field()).toHaveFocus();
  await userEvent.keyboard('rt');
  expect(field()).toHaveValue('port');
});

test('so does an activity that goes away altogether, whose key the focus holds until the grid settles (#968)', async () => {
  pin('I1', 'I2');
  const page = (activities: readonly Activity[]) => <>{grid(activities)}{side({ sideTab: 'search', activities })}</>;
  const { rerender } = render(page(ACTIVITIES));
  measure();
  await userEvent.click(field());
  await userEvent.keyboard('po');
  rerender(page(ACTIVITIES.slice(1)));
  await settle();
  expect(readMonitorFocus().focused).toBe('I2');
  expect(field()).toHaveFocus();
  await userEvent.keyboard('rt');
  expect(field()).toHaveValue('port');
});

test('the field takes no keyboard it did not have: not from the replace field, nor for a panel the user asked for, nor as the side opens again (#968)', async () => {
  inView('I1', 'I2', 'local/hive');
  const { rerender } = render(side({ sideTab: 'search' }));
  act(() => { setSearchPane({ isReplaceOpen: true }); });
  act(() => screen.getByRole('textbox', { name: 'substituir por' }).focus());
  inView('I2', 'local/hive');
  await settle();
  expect(field()).not.toHaveFocus();
  act(() => field().focus());
  focusOn('local/hive');
  await settle();
  expect(field()).not.toHaveFocus();
  act(() => field().focus());
  rerender(side({ sideTab: 'search', isSideOpen: false }));
  inView('I2');
  rerender(side({ sideTab: 'search' }));
  await settle();
  expect(field()).not.toHaveFocus();
});

test('the replace field closes when the side moves to another worktree by itself, so no button of it writes there; a panel the user picks keeps it (#968)', async () => {
  const replaceField = (): HTMLElement | null => screen.queryByRole('textbox', { name: 'substituir por' });
  inView('I1', 'I2', 'local/hive');
  render(side({ sideTab: 'search' }));
  withQuery('port');
  act(() => setSearchPane({ isReplaceOpen: true, replacement: 'door' }));
  focusOn('I2');
  await settle();
  expect(replaceField()).toBeInTheDocument();
  act(() => followFocus('I1'));
  await settle();
  expect(replaceField()).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: /substituir.*one\.txt/i })).toBeInTheDocument();
  inView(); // out, and another one in later
  inView('I2', 'local/hive');
  expect(await screen.findByText('two.txt')).toBeInTheDocument();
  expect(replaceField()).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /substituir.*two\.txt/i })).not.toBeInTheDocument();
});
