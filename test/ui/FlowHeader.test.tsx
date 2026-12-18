import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { type BackLink, FlowHeader, lastPolled } from '@/components/FlowHeader';
import { Flow } from '@/components/Flow';
import { HeaderSlotProvider, useHeaderSlotRef } from '@/components/HeaderSlot';
import { FlowShownContext } from '@/components/MainDock';
import { CreateTaskOpenContext, type CreateTaskRequest } from '@/hooks/use-create-task-dialog';
import { setLanguage } from '@/i18n';
import { type CreateTargets, CreateTargetsContext, HIVE_ONLY } from '@/lib/create-targets';
import { resetViewState } from '@/lib/view-state';
import { setShortcuts } from '@/lib/shortcut-bindings';
import type { RepoSummary, SourceConfig, Task, Stage, State } from '../../src/types';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../../src/types';
import { type WithWork, movedWork } from '../fixtures/work';
import { flowed } from '../fixtures/main-flow.js';
import { DisplayedFlow } from './displayed-flow.js';
import { firstFlow } from './flow-of.js';

const stages: Stage[] = [{ name: 'dev', from: { roadmap: ['Ready'], notes: ['todo'] }, prompt: '/hive-build {url}' }];
const task = (id: string, source: string, extra: Partial<WithWork> = {}): WithWork => ({
  item: { itemId: `I${id}`, id, title: `Task ${id}`, body: '', url: '', source }, stage: 'dev', boardColumn: 'Ready', auto: true, ...extra,
});
const at = (hours: number, minutes: number): string => new Date(2026, 8, 29, hours, minutes).toISOString(); // local time, whatever the TZ
const state = (tasks: Task[], extra: Partial<State> = {}): State => movedWork({
  signal: 'green', signals: SIGNALS_DEFAULTS, maxConcurrent: 1, workers: [], terminals: [], ...flowed(stages, []), tasks, sourceOrder: [], localCount: 0, benchmark: { experiments: [] }, semaphores: {}, activities: [], activityRecords: [], usage: [], budget: {}, usageRules: [], disabledRules: [],
  workspaces: ['hive', 'site', 'docs'], sourceWorkspaces: { roadmap: 'hive', notes: 'site' }, workspaceColors: {}, workspaceMachines: {}, commands: {},
  trees: {}, syncs: { roadmap: { polledAt: at(9, 28) }, notes: { polledAt: at(9, 5) } },
  deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, ...extra,
});
const ROADMAP: SourceConfig = { name: 'roadmap', qualifyId: false, type: 'github', owner: 'acme', number: 6, filter: [], taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'main' } }, rules: [] }, epics: 'show', epicFollows: 'aheadThenBehind', epicDeleteActivity: false, switchAt: 'fila' };
// #1062: a repository on gitlab.com, with no issues read (#792)
const LAB: RepoSummary = { host: 'gitlab.com', repository: 'acme/platform/app', url: 'https://gitlab.com/acme/platform/app', workspace: 'site', openPrs: 2, openIssues: 0, closedIssues: 0, canPush: true, issuesEnabled: false, syncedAt: null };
const tasks = [task('1', 'roadmap', { branch: 'hive/1-pager' }), task('2', 'notes'), task('3', 'roadmap', { branch: 'hive/3-pager' })];
const titles = () => screen.getAllByText(/^#\d Task/).map((el) => el.textContent);
const header = (): HTMLElement => screen.getByRole('region', { name: 'tarefas' });
const chips = (): string[] => within(header()).queryAllByText(/^(hive|site|docs)$/).map((el) => el.textContent ?? '');
const dataTransfer = () => {
  const data = new Map<string, string>();
  return { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? '', effectAllowed: 'move', dropEffect: 'move' };
};
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => vi.unstubAllGlobals());

test('the tasks header reads todas as sources and the latest poll of every source, and no workspace chips (#542, #571, #576)', () => {
  const { rerender } = render(<Flow state={state(tasks)} flow={firstFlow(state(tasks))} />);
  expect(within(header()).getByText('todas as sources')).toBeInTheDocument();
  expect(chips()).toEqual([]);
  expect(within(header()).queryByRole('button', { name: /^(hive|site)$/ })).not.toBeInTheDocument(); // a legend, not a filter
  expect(within(header()).getByText('atualizado 09:28')).toBeInTheDocument();
  rerender(<Flow state={state(tasks, { trees: {}, syncs: {} })} flow={firstFlow(state(tasks, { trees: {}, syncs: {} }))} />);
  expect(within(header()).queryByText(/^atualizado/)).not.toBeInTheDocument();
});

test('buscar tarefas hides the tasks that match neither title, number nor branch, and a drop still reads the full order; ⌘F focuses it and Esc clears and leaves it (#542)', async () => {
  const user = userEvent.setup();
  render(<Flow state={state(tasks)} flow={firstFlow(state(tasks))} />);
  const field = screen.getByRole('textbox', { name: 'buscar tarefas' });
  fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true }); // jsdom is not macOS: CmdOrCtrl is Ctrl
  expect(field).toHaveFocus();
  await user.keyboard('PAGER');
  expect(titles()).toEqual(['#1 Task 1', '#3 Task 3']);
  // #1 before #3 moves it past the hidden #2: with the search's order it would already be there and post nothing
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 40, height: 40, left: 0, right: 0, width: 100, x: 0, y: 0, toJSON: () => undefined } as DOMRect);
  const [one, three] = ['#1 Task 1', '#3 Task 3'].map((text) => screen.getByText(text).closest('li')!);
  const dt = dataTransfer();
  fireEvent.dragStart(one, { dataTransfer: dt });
  fireEvent(three, Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { dataTransfer: dt, clientY: 10 }));
  fireEvent(three, Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: dt, clientY: 10 }));
  expect(fetchMock).toHaveBeenLastCalledWith('/tasks/I1/move', expect.objectContaining({ method: 'POST', body: JSON.stringify({ before: 'I3' }) }));
  fireEvent.dragEnd(one, { dataTransfer: dt });
  rect.mockRestore();
  await user.clear(field);
  await user.type(field, '#2');
  expect(titles()).toEqual(['#2 Task 2']);
  await user.keyboard('{Escape}');
  expect(field).toHaveValue('');
  expect(field).not.toHaveFocus();
  expect(titles()).toEqual(['#1 Task 1', '#2 Task 2', '#3 Task 3']);
});

test('atualizar posts /sources/refresh and stays disabled until it answers (#542)', async () => {
  const user = userEvent.setup();
  let answer: (res: Response) => void = () => undefined;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
  render(<Flow state={state(tasks)} flow={firstFlow(state(tasks))} />);
  const refresh = within(header()).getByRole('button', { name: 'atualizar' });
  await user.click(refresh);
  expect(fetchMock).toHaveBeenLastCalledWith('/sources/refresh', expect.objectContaining({ method: 'POST' }));
  expect(refresh).toBeDisabled();
  answer(new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
  await waitFor(() => expect(refresh).toBeEnabled());
});

test('lastPolled is the latest poll of the shown sources in local HH:MM, undefined before any poll (#542)', () => {
  const syncs = { a: { polledAt: at(9, 5) }, b: { polledAt: at(14, 7) }, c: {} };
  expect(lastPolled(syncs)).toBe('14:07');
  expect(lastPolled(syncs, 'a')).toBe('09:05');
  expect(lastPolled(syncs, 'c')).toBeUndefined();
  expect(lastPolled({})).toBeUndefined();
});

test('F5 refreshes the flow as atualizar does while the flow shows; hidden under Atividades the key is not bound (#585)', async () => {
  const f5 = (): boolean => fireEvent.keyDown(window, { key: 'F5', code: 'F5' }); // refreshFlow off macOS
  const { unmount } = render(<Flow state={state(tasks)} flow={firstFlow(state(tasks))} />);
  expect(f5()).toBe(false);
  await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith('/sources/refresh', expect.objectContaining({ method: 'POST' })));
  unmount();
  fetchMock.mockClear();
  render(<FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} isShown={false} />);
  expect(f5()).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('atualizar shows its refreshFlow keys beside its text, out of its name, and none while the shortcut is off (#670)', () => {
  const { unmount } = render(<FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} />);
  const refresh = within(header()).getByRole('button', { name: 'atualizar' }); // the hint is aria-hidden, so the name stays the text
  expect(refresh).toHaveTextContent('F5'); // jsdom is not macOS
  unmount();
  setShortcuts({ refreshFlow: null });
  onTestFinished(() => setShortcuts({}));
  render(<FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} />);
  expect(within(header()).getByRole('button', { name: 'atualizar' })).toHaveTextContent(/^atualizar$/);
});

test('in the source mode the header names the source and, muted, its type and owner; no chips, no last poll, no tabs, a narrow buscar tarefas (#571)', () => {
  render(<FlowHeader state={state(tasks)} mode={{ kind: 'source', source: ROADMAP }} search="" onSearch={vi.fn()} />);
  expect(within(header()).getByText('roadmap')).toHaveClass('font-semibold', 'text-[13px]');
  expect(within(header()).getByText('github project · acme')).toBeInTheDocument();
  expect(chips()).toEqual([]);
  expect(within(header()).queryByText(/^atualizado/)).not.toBeInTheDocument();
  expect(within(header()).queryAllByRole('tab')).toEqual([]);
  expect(within(header()).getByRole('textbox', { name: 'buscar tarefas' }).closest('label')).toHaveClass('flex-[0_1_200px]');
});

test('the hive source header: hive, then tarefas do hive · sem sync externo; no type or owner line, no last poll (#572, #583)', () => {
  render(<FlowHeader state={state(tasks)} mode={{ kind: 'source', source: 'hive' }} search="" onSearch={vi.fn()} />);
  expect(within(header()).getByText('hive')).toHaveClass('font-semibold', 'text-[13px]');
  expect(within(header()).getByText('tarefas do hive · sem sync externo')).toBeInTheDocument();
  expect(within(header()).queryByText(/github project/)).not.toBeInTheDocument();
  expect(within(header()).queryByText(/^atualizado/)).not.toBeInTheDocument();
});

test('with onRefresh, atualizar runs it instead of polling every source (#756)', async () => {
  const user = userEvent.setup();
  const onRefresh = vi.fn(async () => undefined);
  render(<FlowHeader state={state(tasks)} mode={{ kind: 'source', source: ROADMAP }} search="" onSearch={vi.fn()} onRefresh={onRefresh} />);
  await user.click(within(header()).getByRole('button', { name: 'atualizar' }));
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('with a repository the header shows its workspace square, its name, its workspace, the PRs and issues tabs with GitHub\'s open counts, and its own search (#757, #758)', async () => {
  const user = userEvent.setup();
  const onTab = vi.fn();
  const summary = { host: 'github.com', repository: 'acme/web', url: 'https://github.com/acme/web', workspace: 'site', openPrs: 2, openIssues: 23, closedIssues: 4, canPush: true, issuesEnabled: true, syncedAt: null };
  render(<FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} mode={{ kind: 'repo', header: { summary, tab: 'prs', onTab } }} />);
  expect(within(header()).getByText('web')).toHaveAttribute('title', 'acme/web');
  expect(within(header()).getByText('workspace site')).toBeInTheDocument();
  expect(chips()).toEqual([]);
  expect(within(header()).queryByText(/^atualizado/)).not.toBeInTheDocument();
  expect(within(header()).getByRole('textbox', { name: 'buscar no repositório' })).toBeInTheDocument();
  expect(within(header()).getByRole('tab', { name: 'PRs 2' })).toHaveAttribute('aria-selected', 'true');
  const issues = within(header()).getByRole('tab', { name: 'issues 23' });
  expect(issues).toHaveAttribute('aria-selected', 'false');
  await user.click(issues);
  expect(onTab).toHaveBeenCalledWith('issues');
});

test('a back entry starts the header with ‹ and its label, then a 1×14px divider, before the source\'s name; its title names the key as bound, and a click goes back (#911)', async () => {
  const user = userEvent.setup();
  const onBack = vi.fn();
  const page = (back?: BackLink) => <FlowHeader state={state(tasks)} mode={{ kind: 'source', source: ROADMAP }} back={back} />;
  const { rerender } = render(page());
  expect(within(header()).queryByRole('button', { name: 'issue #458' })).not.toBeInTheDocument();
  rerender(page({ label: 'issue #458', onBack }));
  const back = within(header()).getByRole('button', { name: 'issue #458' }); // ‹ is aria-hidden: the name is the label
  expect(header().firstElementChild).toBe(back);
  expect(back).toHaveTextContent('‹issue #458');
  expect(back).toHaveTextContent('‹issue #458Alt+←');
  expect(back.querySelector('kbd')).toHaveAttribute('aria-hidden', 'true');
  expect(back).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowLeft');
  expect(back).toHaveClass('max-w-[220px]', 'rounded-[6px]', 'text-xs', 'font-medium');
  expect(back).toHaveAttribute('title', 'voltar · Alt+←');
  expect(back.nextElementSibling).toHaveClass('h-3.5', 'w-px', 'bg-border');
  expect(back.nextElementSibling?.nextElementSibling).toHaveTextContent('roadmap');
  await user.click(back);
  expect(onBack).toHaveBeenCalledOnce();
  setShortcuts({ goBack: 'Alt+[' });
  onTestFinished(() => setShortcuts({}));
  rerender(page({ label: 'issue #458', onBack }));
  expect(back).toHaveAttribute('title', 'voltar · Alt+['); // a rebound key shows
  expect(back.querySelector('kbd')).toHaveTextContent('Alt+[');
  expect(back).toHaveAttribute('aria-keyshortcuts', 'Alt+[');
});

const BACK_KEY = { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }; // goBack off macOS: jsdom is not macOS

test('Alt+Left and the mouse\'s back button go back only while a back button shows on a shown flow; another mouse button does nothing (#911)', () => {
  const onBack = vi.fn();
  const page = (isShown: boolean, back?: BackLink) => (
    <FlowShownContext.Provider value={isShown}><FlowHeader state={state(tasks)} back={back} /></FlowShownContext.Provider>
  );
  const { rerender } = render(page(true));
  expect(fireEvent.keyDown(window, BACK_KEY)).toBe(true); // no button: not bound
  expect(fireEvent.mouseUp(window, { button: 3 })).toBe(true);
  rerender(page(true, { label: 'issue #458', onBack }));
  expect(fireEvent.keyDown(window, BACK_KEY)).toBe(false);
  expect(fireEvent.mouseUp(window, { button: 3 })).toBe(false);
  expect(fireEvent.mouseUp(window, { button: 0 })).toBe(true);
  expect(onBack).toHaveBeenCalledTimes(2);
  rerender(page(false, { label: 'issue #458', onBack })); // hidden under Atividades (#596)
  expect(fireEvent.keyDown(window, BACK_KEY)).toBe(true);
  expect(fireEvent.mouseUp(window, { button: 3 })).toBe(true);
  expect(onBack).toHaveBeenCalledTimes(2);
});

test('⌘F leaves buscar tarefas alone while the Settings page is open, and the key goes on unprevented (#689)', () => {
  render(<><Flow state={state(tasks)} flow={firstFlow(state(tasks))} /><div data-settings-page="" /></>);
  const field = screen.getByRole('textbox', { name: 'buscar tarefas' });
  expect(fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true })).toBe(true);
  expect(field).not.toHaveFocus();
});

// A header's center column as Header registers it (#295)
function Slot() {
  return <div data-testid="slot" ref={useHeaderSlotRef()} />;
}
const inSlot = (hasSlot: boolean, isShown = true) => (
  <HeaderSlotProvider>
    {hasSlot && <Slot />}
    <FlowShownContext.Provider value={isShown}><div data-testid="page"><FlowHeader state={state([])} /></div></FlowShownContext.Provider>
  </HeaderSlotProvider>
);

test('under a header slot provider the bar renders in the registered slot, not in its page; nothing while no slot is registered or the flow is hidden; alone it stays in place (#295, #596)', () => {
  const { rerender } = render(inSlot(true));
  expect(screen.getByTestId('slot')).toContainElement(header());
  expect(screen.getByTestId('page')).toBeEmptyDOMElement();
  expect(header()).not.toHaveClass('h-10');
  expect(header()).not.toHaveClass('border-b');
  expect(header().className).toContain('[-webkit-app-region:no-drag]'); // its controls keep their clicks in the dragging header
  rerender(inSlot(true, false));
  expect(screen.queryByRole('region', { name: 'tarefas' })).not.toBeInTheDocument();
  rerender(inSlot(false));
  expect(screen.queryByRole('region', { name: 'tarefas' })).not.toBeInTheDocument();
});

test('with github, GitHub sits right before atualizar, titled abrir no GitHub, its icon muted, and opens the URL in the browser; without it, no button (#352)', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  onTestFinished(() => open.mockRestore());
  const summary = { host: 'github.com', repository: 'acme/web', url: 'https://github.com/acme/web', workspace: 'site', openPrs: 2, openIssues: 23, closedIssues: 4, canPush: true, issuesEnabled: true, syncedAt: null };
  const page = (github?: string) => <FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} mode={{ kind: 'repo', header: { summary, tab: 'issues', onTab: vi.fn() } }} external={github} />;
  const { rerender } = render(page());
  expect(within(header()).queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument();
  rerender(page('https://github.com/acme/web/issues'));
  const github = within(header()).getByRole('button', { name: 'GitHub' }); // the icon is aria-hidden: the name is the label
  expect(github.nextElementSibling).toBe(within(header()).getByRole('button', { name: 'atualizar' }));
  expect(github).toHaveAttribute('title', 'abrir no GitHub');
  expect(github).toHaveClass('shrink-0', 'whitespace-nowrap'); // the search shrinks first
  expect(github.querySelector('svg')).toHaveClass('text-muted-foreground');
  await user.click(github);
  expect(open).toHaveBeenCalledWith('https://github.com/acme/web/issues', '_blank', 'noreferrer');
  setLanguage('en');
  rerender(page('https://github.com/acme/web/issues'));
  expect(within(screen.getByRole('region', { name: 'tasks' })).getByRole('button', { name: 'GitHub' })).toHaveAttribute('title', 'open on GitHub');
});

test('the link-out button names the host of the URL it opens: GitLab on a GitLab repository, titled abrir no GitLab (#1062)', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  onTestFinished(() => open.mockRestore());
  render(<FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} mode={{ kind: 'repo', header: { summary: LAB, tab: 'prs', onTab: vi.fn() } }} external="https://gitlab.com/acme/platform/app/-/merge_requests" />);
  const button = within(header()).getByRole('button', { name: 'GitLab' });
  expect(button).toHaveAttribute('title', 'abrir no GitLab');
  expect(within(header()).queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument();
  await user.click(button);
  expect(open).toHaveBeenCalledWith('https://gitlab.com/acme/platform/app/-/merge_requests', '_blank', 'noreferrer');
});

test('in the tasks mode the display slot sits at the right, right before the search; GitHub never shows there, even when passed (#571, #911)', () => {
  render(<FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} display={<button type="button">exibir</button>} external="https://github.com/acme" />);
  expect(within(header()).getByText('tarefas', { selector: 'span' })).toHaveClass('font-semibold');
  expect(within(header()).getByText('todas as sources').nextElementSibling).toHaveClass('flex-1');
  expect(within(header()).getByRole('button', { name: 'exibir' }).nextElementSibling).toBe(within(header()).getByRole('textbox', { name: 'buscar tarefas' }).closest('label'));
  expect(within(header()).queryByRole('button', { name: 'GitHub' })).not.toBeInTheDocument();
});

const legendOf = (): Element | null => within(header()).getByText('tarefas', { selector: 'span' }).nextElementSibling;

test('the tasks legend reads what it is given, todas as sources without one, and ends the title; no ↺ or ⑂ button is left (#574, #911)', () => {
  const slot = <button type="button">exibir</button>;
  const { rerender } = render(<FlowHeader state={state(tasks)} display={slot} />);
  expect(legendOf()).toHaveTextContent('todas as sources');
  rerender(<FlowHeader state={state(tasks)} legend="hive · roadmap" display={slot} />);
  expect(legendOf()).toHaveTextContent('hive · roadmap');
  expect(legendOf()?.nextElementSibling).toHaveClass('flex-1');
  expect(within(header()).queryByRole('button', { name: /^(↺ voltas|⑂ árvore)$/ })).not.toBeInTheDocument();
});

test('the flowchart\'s exibir counts the flow\'s tasks by source and the legend follows its checkboxes (#574)', async () => {
  resetViewState();
  onTestFinished(() => resetViewState());
  const user = userEvent.setup();
  render(<DisplayedFlow state={state(tasks)} flow={firstFlow(state(tasks))} sources={{ sources: [ROADMAP], auth: 'cli' }} />);
  await user.click(within(header()).getByRole('button', { name: 'exibir' }));
  const pop = within(screen.getByRole('dialog'));
  expect(pop.getByRole('checkbox', { name: 'roadmap' }).closest('label')).toHaveTextContent(/2$/); // #1 and #3; #2's notes is no configured source
  expect(pop.getByRole('radiogroup', { name: 'setas' })).toBeInTheDocument();
  await user.click(pop.getByRole('checkbox', { name: 'hive' }));
  expect(legendOf()).toHaveTextContent('roadmap');
  await user.click(pop.getByRole('checkbox', { name: 'roadmap' }));
  expect(legendOf()).toHaveTextContent('nenhuma source');
});

// #774: roadmap with a repository for new issues, as createTargetsOf lists it
const PLACED: CreateTargets = { ...HIVE_ONLY, sources: [{ name: 'roadmap', type: 'github', repository: 'acme/app' }] };
const withCreate = (source: SourceConfig | 'hive', targets: CreateTargets, open?: (request: CreateTaskRequest) => void) => (
  <CreateTargetsContext.Provider value={targets}>
    <CreateTaskOpenContext.Provider value={open}><FlowHeader state={state(tasks)} mode={{ kind: 'source', source }} search="" onSearch={vi.fn()} /></CreateTaskOpenContext.Provider>
  </CreateTargetsContext.Provider>
);
const createButton = (name = '+ criar tarefa'): HTMLElement | null => within(header()).queryByRole('button', { name });

test('+ criar tarefa sits before the search on the hive source and on a GitHub source with a repository, an xs outline titled for what it opens; a click opens the dialog on that source (#774)', async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  const { rerender } = render(withCreate('hive', HIVE_ONLY, open));
  const button = createButton()!;
  expect(button).toHaveAttribute('data-variant', 'outline');
  expect(button).toHaveAttribute('data-size', 'xs');
  expect(button).toHaveAttribute('title', 'criar tarefa nesta source · abre o diálogo criar tarefa');
  expect(button.nextElementSibling).toBe(within(header()).getByRole('textbox', { name: 'buscar tarefas' }).closest('label'));
  await user.click(button);
  expect(open).toHaveBeenLastCalledWith({ source: 'hive' });
  rerender(withCreate(ROADMAP, PLACED, open));
  await user.click(createButton()!);
  expect(open).toHaveBeenLastCalledWith({ source: 'roadmap' });
  setLanguage('en');
  rerender(withCreate(ROADMAP, PLACED, open));
  expect(within(screen.getByRole('region', { name: 'tasks' })).getByRole('button', { name: '+ create task' })).toHaveAttribute('title', 'create a task in this source · opens the create-task dialog');
});

test('no + criar tarefa on a GitHub source with no repository for new issues, on the hive source with hive off, outside the source mode, or with no provider (#774)', () => {
  const open = vi.fn();
  const { rerender } = render(withCreate(ROADMAP, HIVE_ONLY, open)); // a Jira source takes this branch too: no repository, so not in sources
  expect(createButton()).toBeNull();
  rerender(withCreate('hive', { ...HIVE_ONLY, hiveSource: false }, open));
  expect(createButton()).toBeNull();
  rerender(<CreateTaskOpenContext.Provider value={open}><FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} /></CreateTaskOpenContext.Provider>);
  expect(createButton()).toBeNull();
  rerender(<FlowHeader state={state(tasks)} mode={{ kind: 'source', source: 'hive' }} search="" onSearch={vi.fn()} />);
  expect(createButton()).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

test('a back to the last flow is titled for it, by the key as bound now; with goBack off neither kind shows a kbd or aria-keyshortcuts and the title is voltar (#921)', () => {
  const page = (back: BackLink) => <FlowHeader state={state(tasks)} back={back} />;
  const { rerender } = render(page({ label: 'build', onBack: vi.fn(), toFlow: true }));
  const back = within(header()).getByRole('button', { name: 'build' });
  expect(back).toHaveAttribute('title', 'voltar ao último fluxo · Alt+← ou o botão voltar do mouse');
  expect(back).toHaveTextContent('‹buildAlt+←');
  setShortcuts({ goBack: null });
  onTestFinished(() => setShortcuts({}));
  rerender(page({ label: 'build', onBack: vi.fn(), toFlow: true }));
  expect(back).toHaveAttribute('title', 'voltar');
  expect(back.querySelector('kbd')).toBeNull();
  expect(back).not.toHaveAttribute('aria-keyshortcuts');
  rerender(page({ label: 'voltar', onBack: vi.fn() }));
  expect(within(header()).getByRole('button', { name: 'voltar' })).toHaveAttribute('title', 'voltar');
  setLanguage('en');
  setShortcuts({});
  rerender(page({ label: 'build', onBack: vi.fn(), toFlow: true }));
  expect(within(screen.getByRole('region', { name: 'tasks' })).getByRole('button', { name: 'build' })).toHaveAttribute('title', 'back to the last flow · Alt+← or the mouse back button');
});

test('the tasks header (todas em lista) and a repository list start with the back when given (#921)', () => {
  const summary = { host: 'github.com', repository: 'acme/web', url: 'https://github.com/acme/web', workspace: 'site', openPrs: 2, openIssues: 23, closedIssues: 4, canPush: true, issuesEnabled: true, syncedAt: null };
  const back: BackLink = { label: 'build', onBack: vi.fn(), toFlow: true };
  const { rerender } = render(<FlowHeader state={state(tasks)} search="" onSearch={vi.fn()} back={back} />);
  expect(header().firstElementChild).toBe(within(header()).getByRole('button', { name: 'build' }));
  rerender(<FlowHeader state={state(tasks)} mode={{ kind: 'repo', header: { summary, tab: 'prs', onTab: vi.fn() } }} back={back} />);
  expect(header().firstElementChild).toBe(within(header()).getByRole('button', { name: 'build' }));
});

test('a GitLab repository\'s header shows its PRs tab alone; a GitHub one shows PRs and issues (#1062)', () => {
  const repoHeader = (summary: RepoSummary) => <FlowHeader state={state(tasks)} mode={{ kind: 'repo', header: { summary, tab: 'prs', onTab: vi.fn() } }} />;
  const { rerender } = render(repoHeader(LAB));
  const tabs = (): (string | null)[] => within(within(header()).getByRole('tablist')).getAllByRole('tab').map((tab) => tab.textContent);
  expect(tabs()).toEqual(['PRs 2']);
  rerender(repoHeader({ ...LAB, host: 'github.com', repository: 'acme/web', url: 'https://github.com/acme/web', openIssues: 23, issuesEnabled: true }));
  expect(tabs()).toEqual(['PRs 2', 'issues 23']);
});
