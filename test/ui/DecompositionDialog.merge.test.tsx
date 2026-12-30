import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DecompositionHost } from '@/components/DecompositionDialog';
import { approvalMark, MergeToastHost } from '@/components/MergeToastHost';
import { closeDecomposition, openDecomposition, resetDecompositionWrites, writeDecomposition } from '@/hooks/use-decomposition-write';
import { setLanguage } from '@/i18n';
import { approveTask } from '@/lib/approve';
import { isPressed } from '@/lib/approve-press';
import { MERGE_METHOD_KEY } from '@/lib/merge-method';
import { forgetMerge } from '@/lib/merge-press';
import { toast } from '@/lib/toast';
import type { DecompositionPreview, State } from '../../src/types';
import { ACTIVITY_ID, APP_PR, AWAITED, type Awaiting, awaitingState, DOCS_PR, openPr, runOf } from './approval-state';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

// The create dialog of a stage that also merges (#1240), and the refusal told to the window that pressed.
const BOTH = { onApprove: ['createTasks', 'merge'], result: { decomposition: 'decomposition.md' }, prs: openPr(APP_PR) } satisfies Awaiting;
const WRITTEN = { ...BOTH, result: { decomposition: 'decomposition.md', decompositionIssues: { done: 7, pr: 88 } }, prs: openPr(APP_PR, DOCS_PR) } satisfies Awaiting;
const MERGING = awaitingState({ ...WRITTEN, merge: runOf('running', { state: 'merging' }) });
const CHECKS = awaitingState({ ...WRITTEN, merge: runOf('running', { state: 'checks' }) });
const REFUSED = awaitingState({ ...WRITTEN, merge: runOf('refused', { state: 'refused', refusal: 'checks' }) });
const DELIVERY = { repository: 'acme/docs', branch: 'hive/1', path: 'decomposition.md' };
const PREVIEW: DecompositionPreview = {
  title: 'Task 1', issues: 7, blockers: 0, suggestions: 0, problems: [], warnings: [], repository: 'acme/app', delivery: DELIVERY, sources: [{ name: 'board', statuses: ['Ready'], column: 'Ready' }],
};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let preview: DecompositionPreview = PREVIEW;
let previewStatus = 200;
let answer: () => Response | Promise<Response> = () => json({ ok: true });
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  if (init?.method === 'POST') return answer();
  if (String(input).endsWith('/approval/merge')) return json({ prs: [{ url: APP_PR, methods: ['merge', 'squash'], head: 'a'.repeat(40) }] });
  return json(previewStatus === 200 ? preview : { error: 'no file' }, previewStatus);
});
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [String(url), JSON.parse(String(init?.body))]);
const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const hosts = (state: State, openTask?: (taskId: string) => void) => <><DecompositionHost state={state} /><MergeToastHost state={state} openTask={openTask} /></>;
async function open(setup: Awaiting = BOTH, name = 'Criar issues e mergear', openTask?: (taskId: string) => void) {
  openDecomposition(ACTIVITY_ID, '#1');
  const view = render(hosts(awaitingState(setup), openTask));
  await screen.findByText(/^7 issues/);
  // the title lands with the merge read, after the preview: on a slow runner the dialog is still aria-busy here
  expect(await screen.findByRole('dialog', { name })).toBeInTheDocument();
  return { user: userEvent.setup(), show: (state: State) => view.rerender(hosts(state, openTask)) };
}

beforeEach(() => {
  setLanguage('pt'); localStorage.clear(); resetDecompositionWrites(); forgetMerge(ACTIVITY_ID);
  preview = PREVIEW; previewStatus = 200; answer = () => json({ ok: true });
  vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); vi.mocked(toast.error).mockClear();
});
afterEach(() => vi.unstubAllGlobals());

test('the dialog says it merges, what and in which order, and posts the methods beside the choice (#1240)', async () => {
  localStorage.setItem(MERGE_METHOD_KEY, JSON.stringify({ 'acme/docs': 'squash', 'acme/app': 'merge' }));
  const { user } = await open();
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('merge PR da decomposição (squash), depois #517 (merge commit)'));
  await user.click(button('criar issues e mergear'));
  expect(posts()).toEqual([[`/activities/${ACTIVITY_ID}/decomposition`, { source: 'board', column: 'Ready', methods: { 'acme/docs': 'squash', 'acme/app': 'merge' }, heads: { [APP_PR]: 'a'.repeat(40) } }]]);
});

test('in a wait with conditions still to pass the dialog only creates, says no merge, and closes once created (#1240)', async () => {
  const { user } = await open({ ...BOTH, wait: { conditions: ['approval', 'ci', 'merge'], passed: [] } }, 'Criar issues');
  expect(screen.getByRole('dialog')).not.toHaveTextContent('merge');
  await user.click(button('criar issues'));
  expect(posts()).toEqual([[`/activities/${ACTIVITY_ID}/decomposition`, { source: 'board', column: 'Ready' }]]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a condition lost while the tasks were created closes the dialog too: nothing is merging (#1240)', async () => {
  const wait = { conditions: ['approval', 'ci', 'merge'], passed: ['ci'] } satisfies Awaiting['wait'];
  const { user, show } = await open({ ...BOTH, wait });
  await user.click(button('criar issues e mergear'));
  show(awaitingState({ ...WRITTEN, wait: { ...wait, passed: [] } }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a file already on the default branch says no PR is opened and merges the other ones (#1240)', async () => {
  preview = { ...PREVIEW, delivery: { ...DELIVERY, branch: 'main', onDefault: true } };
  await open();
  expect(screen.getByText('o arquivo já está em main: nenhum PR é aberto')).toBeInTheDocument();
  expect(screen.getByRole('dialog')).not.toHaveTextContent('PR da decomposição');
});

test('with nothing to merge, or in a stage that does not merge, the dialog reads and posts as before (#1240)', async () => {
  preview = { ...PREVIEW, delivery: { ...DELIVERY, onDefault: true } };
  await open({ ...BOTH, prs: [] }, 'Criar issues');
  expect(button('criar issues')).toBeEnabled();
  act(() => closeDecomposition(ACTIVITY_ID));
  preview = PREVIEW;
  const { user } = await open({ ...BOTH, onApprove: ['createTasks'] }, 'Criar issues');
  await user.click(button('criar issues'));
  expect(posts()[0][1]).toEqual({ source: 'board', column: 'Ready' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('after creating, the dialog follows the merge and its checks, and closes once the approval ends (#1240)', async () => {
  const { user, show } = await open();
  let release = (): void => undefined;
  answer = () => new Promise((resolve) => { release = () => resolve(json({ ok: true })); });
  await user.click(button('criar issues e mergear'));
  expect(screen.getByRole('status')).toHaveTextContent('pode fechar: a criação e o merge continuam em segundo plano.');
  await act(async () => release());
  expect(button('mergeando…')).toBeDisabled(); // the State has not shown the run yet
  show(MERGING);
  expect(screen.getByRole('status')).toHaveTextContent('7 issues criadas. mergeando #88, 2 de 2. pode fechar: o merge continua em segundo plano.');
  show(CHECKS);
  expect(screen.getByRole('status')).toHaveTextContent('7 issues criadas. aguardando os checks de #88 para mergear.');
  show({ ...MERGING, activities: MERGING.activities.map(({ approval: _ended, ...a }) => a) });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(toast.error).not.toHaveBeenCalled();
});

test('a refusal stays in the dialog with what was created, and its primary approves again (#1240)', async () => {
  const { user, show } = await open();
  await user.click(button('criar issues e mergear'));
  show(MERGING);
  show(REFUSED);
  expect(screen.getByRole('alert')).toHaveTextContent('As 7 issues foram criadas. O merge de #88 foi recusado: um check obrigatório falhou. A tarefa continua aguardando: corrija e aprove de novo.');
  expect(toast.error).not.toHaveBeenCalled(); // the dialog says it
  await user.click(button('aprovar e mergear'));
  expect(posts().at(-1)?.[0]).toBe(`/activities/${ACTIVITY_ID}/approve`);
});

test('a merge that could not start after the issues were created says so and offers the approval, not the creation (#1240)', async () => {
  const { user, show } = await open();
  answer = () => json({ error: 'GitHub is down', code: 'merge' }, 503);
  const reads = (): number => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/approval/merge')).length;
  const before = reads();
  await user.click(button('criar issues e mergear'));
  await waitFor(() => expect(reads()).toBe(before + 1)); // the next press goes with the commits that are there now
  show(awaitingState(WRITTEN));
  expect(await screen.findByRole('alert')).toHaveTextContent('GitHub is down. abra o PR para ver o motivo e aprove de novo.');
  expect(button('aprovar e mergear')).toBeEnabled();
});

test('closed, the refusal is one toast in the window that pressed, with what was created and the way to the task (#1240)', async () => {
  const openTask = vi.fn();
  const { user, show } = await open(BOTH, undefined, openTask);
  await user.click(button('criar issues e mergear'));
  act(() => closeDecomposition(ACTIVITY_ID));
  show(MERGING);
  show(REFUSED);
  show({ ...REFUSED });
  expect(toast.error).toHaveBeenCalledTimes(1);
  const [title, options] = vi.mocked(toast.error).mock.calls[0]!;
  expect([title, options?.description]).toEqual(['O merge de #88 foi recusado', 'Um check obrigatório falhou. As issues de #1 foram criadas. Corrija e aprove de novo.']);
  (options as unknown as { action: { onClick(): void } }).action.onClick();
  expect(openTask).toHaveBeenCalledWith('I1');
});

test('an approval pressed again tells only its own refusal, none another window pressed, and none its status box shows (#1240)', async () => {
  const { rerender } = render(hosts(REFUSED));
  expect(toast.error).not.toHaveBeenCalled(); // not pressed here
  approveTask(AWAITED, REFUSED, ACTIVITY_ID);
  rerender(hosts({ ...REFUSED }));
  expect(toast.error).not.toHaveBeenCalled(); // still the refusal the press found
  rerender(hosts(MERGING));
  rerender(hosts(REFUSED));
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(vi.mocked(toast.error).mock.calls[0]![1]).toEqual({ description: 'Um check obrigatório falhou. Corrija e aprove de novo.' });
  await waitFor(() => expect(isPressed(ACTIVITY_ID)).toBe(false)); // the first press was answered, so the next one is sent
  approveTask(AWAITED, MERGING, ACTIVITY_ID);
  rerender(<><div {...approvalMark(ACTIVITY_ID)} />{hosts(REFUSED)}</>);
  expect(toast.error).toHaveBeenCalledTimes(1);
});

test('a write that fails names the button as the dialog does (#1240)', async () => {
  answer = () => json({ error: 'x', code: 'transient' }, 502);
  openDecomposition(ACTIVITY_ID, '#1');
  closeDecomposition(ACTIVITY_ID);
  await writeDecomposition(ACTIVITY_ID, { source: 'board', column: 'Ready' }, { methods: {}, heads: {} });
  expect(vi.mocked(toast.error).mock.calls[0]![1]?.description).toContain('clique em "criar issues e mergear" de novo');
});

// The dialog opened, in a window that wrote nothing, on a goal whose issues all exist
async function reopened(setup: Awaiting = WRITTEN) {
  openDecomposition(ACTIVITY_ID, '#1');
  const view = render(hosts(awaitingState(setup)));
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'false'));
  return { show: (state: State) => view.rerender(hosts(state)) };
}

test('with every issue created and the merge left, the State alone shows it: no pickers, and the primary approves without writing again (#1352)', async () => {
  await reopened();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^7 issues criadas\. Falta mergear os PRs\.$/));
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByRole('dialog')).toHaveTextContent(/merge #88.*, depois #517/); // the decomposition's PR first
  expect(screen.queryByRole('button', { name: 'criar issues e mergear' })).toBeNull();
  fireEvent.click(button('aprovar e mergear'));
  expect(posts().map(([url]) => url)).toEqual([`/activities/${ACTIVITY_ID}/approve`]);
});

test('with the file gone the created step leaves the count out and shows no read error (#1352)', async () => {
  previewStatus = 404;
  await reopened();
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/decomposition'))).toBe(true));
  await act(async () => undefined);
  expect(screen.getByRole('status')).toHaveTextContent(/^Tudo foi criado\. Falta mergear os PRs\.$/);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('aprovar e mergear')).toBeEnabled();
});

test('created with no PR left, the line says only what was created and the button only approves (#1352)', async () => {
  await reopened({ ...WRITTEN, prs: [] });
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^7 issues criadas\.$/));
  expect(button('aprovar')).toBeEnabled();
});

test('the created step closes with its approval, and with its task gone (#1352)', async () => {
  const { show } = await reopened();
  const state = awaitingState(WRITTEN);
  show({ ...state, tasks: [], activities: [] });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('two clicks in one tick send one request, on create and on approve and merge; a refusal gives the button back (#1352)', async () => {
  const { show } = await open();
  let release = (): void => undefined;
  answer = () => new Promise((resolve) => { release = () => resolve(json({ error: 'GitHub is down', code: 'merge' }, 409)); });
  const create = button('criar issues e mergear');
  fireEvent.click(create);
  fireEvent.click(create);
  expect(posts()).toHaveLength(1);
  await act(async () => release());
  show(awaitingState(WRITTEN));
  const approve = button('aprovar e mergear');
  fireEvent.click(approve);
  fireEvent.click(approve);
  expect(posts()).toHaveLength(2);
  expect(approve).toBeDisabled();
  await act(async () => release());
  await waitFor(() => expect(button('aprovar e mergear')).toBeEnabled());
});

test('a write whose answer was lost leaves no error over what was created (#1352)', async () => {
  const { show } = await open();
  answer = () => Promise.reject(new TypeError('Failed to fetch'));
  await act(async () => { fireEvent.click(button('criar issues e mergear')); });
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('Failed to fetch'));
  show(awaitingState(WRITTEN));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^7 issues criadas\. Falta mergear os PRs\.$/));
  expect(screen.getByRole('dialog')).not.toHaveTextContent('Failed to fetch');
});
