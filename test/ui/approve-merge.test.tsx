import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { StatusBox } from '@/components/DetailSections';
import { Flow } from '@/components/Flow';
import { closeDecomposition } from '@/hooks/use-decomposition-write';
import { setLanguage } from '@/i18n';
import { MergeToastHost } from '@/components/MergeToastHost';
import { forgetApprovalPrs, shownHeads } from '@/lib/approval-prs';
import { approveLabel } from '@/lib/approve';
import { resetApprovePresses } from '@/lib/approve-press';
import { MERGE_METHOD_KEY, rememberedMethods } from '@/lib/merge-method';
import { operationsFor } from '@/lib/operations';
import { approveCase, type ApproveCase } from '@/lib/task-state';
import type { State } from '../../src/types';
import { ACTIVITY_ID, APP_PR, AWAITED, type Awaiting, awaitingState, DOCS_PR, openPr, runOf } from './approval-state';
import { firstFlow } from './flow-of.js';
import { ctxOf } from './search-fixtures';

// What approving says and does in each case (#1240): the status box, the card, the A key and the search (the menu: approval-menu.test.tsx).
const PENDING = { decomposition: 'decomposition.md' };
const MERGING = runOf('running', { state: 'merging' });
const CHECKS = runOf('running', { state: 'checks' });
const CONFLICT = runOf('refused', { state: 'refused', refusal: 'conflict', base: 'main' });
const BLOCKED: Awaiting = { wait: { conditions: ['approval', 'ci', 'reviews', 'merge'], passed: ['reviews'] } };
const heads = { [APP_PR]: 'a'.repeat(40), [DOCS_PR]: 'b'.repeat(40) };
const rows = { prs: [{ url: APP_PR, methods: ['merge', 'squash'], head: heads[APP_PR] }, { url: DOCS_PR, methods: ['merge'], head: heads[DOCS_PR] }] };
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
  new Response(JSON.stringify(String(input).endsWith('/approval/merge') ? rows : { ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
const posts = (): [string, unknown][] => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [String(url), init?.body === undefined ? undefined : JSON.parse(String(init.body))]);

beforeEach(() => { setLanguage('pt'); localStorage.clear(); forgetApprovalPrs(); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); });
afterEach(() => { act(() => closeDecomposition(ACTIVITY_ID)); vi.unstubAllGlobals(); });

const box = (setup: Awaiting = {}) => {
  const view = render(<StatusBox task={AWAITED} state={awaitingState(setup)} isActivity={false} />);
  return { ...view, show: (next: Awaiting) => view.rerender(<StatusBox task={AWAITED} state={awaitingState(next)} isActivity={false} />) };
};
const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const list = (): string[] => within(screen.getByRole('list', { name: 'PRs que a aprovação mergeia' })).getAllByRole('listitem').map((li) => li.textContent ?? '');

const CASES: [Awaiting, ApproveCase, string][] = [
  [{ onApprove: [] }, 'plain', 'aprovar'], [{ prs: [] }, 'plain', 'aprovar'], [{}, 'merge', 'aprovar e mergear'],
  [{ onApprove: ['createTasks'], result: PENDING }, 'create', 'criar issues'], [{ onApprove: ['createTasks', 'merge'], result: PENDING }, 'create', 'criar issues'],
  [{ onApprove: [], result: PENDING }, 'plain', 'aprovar'], [{ onApprove: ['createTasks'], result: PENDING, syncs: {} }, 'create', 'criar tarefas'],
  [{ merge: MERGING }, 'merging', 'mergeando…'], [{ merge: CHECKS }, 'checks', 'aguardando checks…'], [{ merge: CONFLICT }, 'refused', 'aprovar e mergear'],
];
test('each case has its name and the words of its button (#1240)', () => {
  for (const [setup, which, label] of CASES) {
    const state = awaitingState(setup);
    expect([approveCase(AWAITED, state, true), approveLabel(AWAITED, state, true)], JSON.stringify(setup)).toEqual([which, label]);
  }
});

test('the status box lists what approving merges, in order, with the method last used, and posts it (#1240)', async () => {
  localStorage.setItem(MERGE_METHOD_KEY, JSON.stringify({ 'acme/app': 'squash' }));
  const user = userEvent.setup();
  box();
  expect(screen.getByRole('status')).toHaveTextContent('ao aprovar, mergeia nesta ordem');
  await waitFor(() => expect(list()).toEqual(['#517appsquash', '#88docsmerge commit']));
  await user.click(button('aprovar e mergear'));
  expect(posts()).toEqual([[`/activities/${ACTIVITY_ID}/approve`, { methods: { 'acme/app': 'squash' }, heads }]]);
});

test('two clicks in one tick send one request; the button is off, keeping the focus, until a refusal gives it back (#1352)', async () => {
  let refuse = (): void => undefined;
  box();
  await waitFor(() => expect(list()).toEqual(['#517appsquash', '#88docsmerge commit']));
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
    refuse = () => resolve(new Response(JSON.stringify({ error: 'moved' }), { status: 409, headers: { 'content-type': 'application/json' } }));
  }));
  const approve = button('aprovar e mergear');
  approve.focus();
  fireEvent.click(approve);
  fireEvent.click(approve);
  expect(posts()).toHaveLength(1);
  expect(approve).toHaveAttribute('aria-disabled', 'true');
  expect(approve).toHaveFocus();
  await act(async () => refuse());
  await waitFor(() => expect(approve).not.toHaveAttribute('aria-disabled'));
  fireEvent.click(approve);
  expect(posts()).toHaveLength(2);
});

test('a list whose methods cannot be read shows its PRs and still approves; a stage that does not merge shows none (#1240)', async () => {
  fetchMock.mockImplementationOnce(async () => new Response('{"error":"offline"}', { status: 502 }));
  const { show } = box();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  expect(list()).toEqual(['#517app', '#88docs']);
  expect(button('aprovar e mergear')).not.toHaveAttribute('aria-disabled');
  show({ onApprove: [] });
  expect(screen.queryByRole('list', { name: 'PRs que a aprovação mergeia' })).not.toBeInTheDocument();
});

test('with tasks to create the list starts with the PR their write opens, until it is recorded (#1240)', () => {
  const { show } = box({ onApprove: ['createTasks', 'merge'], result: PENDING });
  expect(screen.getByRole('status')).toHaveTextContent('depois de criar as issues, mergeia nesta ordem');
  expect(list()[0]).toBe('PR da decomposiçãoaberto ao criar');
  show({ onApprove: ['createTasks', 'merge'], result: PENDING, prs: [] });
  expect(list()).toHaveLength(1);
  show({ onApprove: ['createTasks', 'merge'], result: { ...PENDING, decompositionIssues: { pr: 88 } } });
  expect(list().map((row) => row.slice(0, 3))).toEqual(['#88', '#51']);
});

test('while it merges the button is off but keeps the focus, and the feedback leaves with its text kept for a refusal (#1240)', async () => {
  const user = userEvent.setup();
  const { show } = box({ approval: { until: '2099-01-01T00:00:00.000Z' } });
  await user.type(screen.getByLabelText('Feedback'), 'split it');
  button('aprovar e mergear').focus();
  show({ merge: MERGING, approval: { until: '2099-01-01T00:00:00.000Z' } });
  expect(screen.getByRole('region', { name: 'mergeando…' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('mergeando 2 de 2');
  expect(list()).toEqual(['#517appmergeado', '#88docsmergeando…']);
  expect(button('mergeando…')).toHaveAttribute('aria-disabled', 'true');
  expect(button('mergeando…')).toHaveFocus();
  await user.click(button('mergeando…'));
  expect(posts()).toEqual([]);
  expect(screen.getByLabelText('Feedback')).not.toBeVisible();
  expect(screen.queryByRole('button', { name: 'estender' })).not.toBeInTheDocument();
  show({ merge: CONFLICT });
  expect(screen.getByLabelText('Feedback')).toBeVisible();
  expect(screen.getByLabelText('Feedback')).toHaveValue('split it');
});

test('waiting for checks names the PR it waits for and keeps the feedback box (#1240)', () => {
  box({ merge: CHECKS });
  expect(screen.getByRole('region', { name: 'aguardando checks' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('aguardando os checks de #88 · 2 de 2');
  expect(button('aguardando checks…')).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByLabelText('Feedback')).toBeVisible();
});

test('a refusal says which PR, why, what stays merged and what to do, for each reason (#1240)', () => {
  const { show } = box({ merge: CONFLICT });
  const alert = (): string | null => screen.getByRole('alert').textContent;
  expect(alert()).toBe('o merge de #88 foi recusado: em conflito com main. #517 já foi mergeado e continua assim. resolva o conflito e aprove de novo: só falta #88.');
  expect(screen.getByRole('status')).toHaveTextContent('merge parado');
  expect(list()[1]).toBe('#88docsnão mergeado');
  const refused = (refusal: 'checks' | 'permission' | 'headMoved' | 'staleBase' | 'other', url = DOCS_PR): string | null => {
    show({ merge: { state: 'refused', prs: [{ ...CONFLICT.prs[1], url, refusal }] } });
    return alert();
  };
  expect(refused('checks')).toBe('o merge de #88 foi recusado: um check obrigatório falhou. corrija e aprove de novo.');
  expect(refused('permission')).toBe('o merge de #88 foi recusado: sem permissão de escrita em acme/docs. peça o merge a um mantenedor.');
  expect(refused('headMoved')).toBe('o merge de #88 foi recusado: o PR recebeu commits novos. confira os commits e aprove de novo.');
  expect(refused('staleBase')).toBe('o merge de #88 foi recusado: a base dele é a branch de um PR já mergeado ou fechado. mude a base do PR e aprove de novo.');
  expect(refused('other')).toContain('o GitHub recusou o merge');
  expect(refused('other', 'https://gitlab.com/acme/docs/-/merge_requests/88')).toContain('o GitLab recusou o merge');
});

test('while a condition of the wait is still to pass there is no approve and no feedback box; both come once it passes (#1268)', () => {
  const { show } = box(BLOCKED);
  expect(screen.queryByRole('button', { name: 'aprovar e mergear' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Feedback')).not.toBeInTheDocument();
  show({ wait: { conditions: ['approval', 'ci', 'merge'], passed: ['ci'] } });
  expect(button('aprovar e mergear')).not.toHaveAttribute('aria-disabled');
  expect(screen.getByLabelText('Feedback')).toBeInTheDocument();
});

const flow = (setup: Awaiting) => {
  const state: State = awaitingState(setup);
  const view = render(<Flow state={state} flow={firstFlow(state)} />);
  return { ...view, card: screen.getByText('#1 Task 1').closest('li')! };
};

test('the card, with no list, sends the commits its window read when the approval began, and reads them again after a refused press (#1240)', async () => {
  const user = userEvent.setup();
  const state = awaitingState({});
  const reads = (): number => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/approval/merge')).length;
  const both = () => <><Flow state={state} flow={firstFlow(state)} /><MergeToastHost state={state} /></>;
  const { rerender } = render(both());
  await waitFor(() => expect(reads()).toBe(1));
  rerender(both());
  expect(reads()).toBe(1);
  fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: 'moved' }), { status: 409, headers: { 'content-type': 'application/json' } }));
  await user.click(button('aprovar e mergear'));
  expect(posts()).toEqual([[`/activities/${ACTIVITY_ID}/approve`, { methods: {}, heads }]]);
  await waitFor(() => expect(reads()).toBe(2));
});

test('a PR that joins the task adds its commit and leaves the ones read when the approval began (#1240)', async () => {
  const prs = (head: string) => ({ prs: [{ url: APP_PR, methods: ['merge'], head }, { url: DOCS_PR, methods: ['merge'], head: heads[DOCS_PR] }] });
  const answer = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  fetchMock.mockImplementationOnce(answer({ prs: prs(heads[APP_PR]!).prs.slice(0, 1) })).mockImplementationOnce(answer(prs('c'.repeat(40))));
  const { rerender } = render(<MergeToastHost state={awaitingState({ prs: openPr(APP_PR) })} />);
  await waitFor(() => expect(shownHeads(ACTIVITY_ID, [APP_PR])).toEqual({ [APP_PR]: heads[APP_PR] }));
  rerender(<MergeToastHost state={awaitingState({})} />);
  await waitFor(() => expect(shownHeads(ACTIVITY_ID, [APP_PR, DOCS_PR])).toEqual(heads));
});

test('PRs of more than one owner show their whole repository (#1240)', () => {
  box({ prs: openPr(APP_PR, 'https://github.com/evil/app/pull/9') });
  expect(list()).toEqual(['#517acme/app', '#9evil/app']);
});

test('the card says mergear, its whole action in its name; no button while a condition holds; abrir and the run\'s word while it merges (#1240)', async () => {
  const user = userEvent.setup();
  const { unmount } = flow({});
  expect(button('aprovar e mergear')).toHaveTextContent(/^mergear$/);
  await user.click(button('aprovar e mergear'));
  expect(posts()).toEqual([[`/activities/${ACTIVITY_ID}/approve`, { methods: {}, heads: {} }]]);
  unmount();
  const blocked = flow(BLOCKED);
  expect(within(blocked.card).queryByRole('button')).not.toBeInTheDocument();
  blocked.unmount();
  const { card: checks, unmount: leave } = flow({ merge: CHECKS });
  expect(within(checks).getByRole('button', { name: 'abrir' })).toBeInTheDocument();
  expect(within(checks).getByText('aguardando checks')).toHaveClass('text-external');
  expect(checks).toHaveClass('border-external');
  leave();
  const refused = flow({ merge: CONFLICT }).card;
  expect(within(refused).getByText('merge recusado')).toHaveClass('text-destructive');
  expect(within(refused).getByRole('button', { name: 'aprovar e mergear' })).toBeInTheDocument();
  expect(refused).toHaveClass('border-destructive');
});

test('the card keeps the review colour and shows no button from the press on, between one PR and the next too (#1289)', () => {
  const footer = (card: HTMLElement) => card.lastElementChild!;
  for (const [merge, word] of [[runOf('running', { state: 'queued' }), 'mergeando…'], [MERGING, 'mergeando…']] as const) {
    const { card, unmount } = flow({ merge });
    expect(card).toHaveClass('border-review');
    expect(within(card).getByText(word)).toHaveClass('text-review');
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
    expect(footer(card)).toHaveClass('min-h-6');
    unmount();
  }
  const idle = flow({}).card;
  expect(footer(idle)).not.toHaveClass('min-h-6');
});

test('A presses what the button does, and nothing while it is off (#1240)', () => {
  for (const [setup, sent] of [[{}, 1], [{ onApprove: [] }, 1], [{ merge: MERGING }, 0], [{ merge: CHECKS }, 0], [{ merge: CONFLICT }, 1]] as [Awaiting, number][]) {
    fetchMock.mockClear();
    resetApprovePresses(); // #1352: each case presses the same approval, and the one before it is still unanswered
    const { card, unmount } = flow(setup);
    fireEvent.keyDown(card, { key: 'a' });
    expect(posts(), JSON.stringify(setup)).toHaveLength(sent);
    unmount();
  }
  const { card } = flow(BLOCKED);
  expect([fireEvent.keyDown(card, { key: 'a' }), fireEvent.keyDown(card, { key: 'f' })]).toEqual([true, true]); // #1268: no item, the keys go on
});

test('the search lists the same press by its name, and no row while it is off (#1240)', () => {
  const labels = (setup: Awaiting): string[] => {
    const state = awaitingState(setup);
    const ctx = ctxOf(state, { focus: { kind: 'task', task: state.tasks[0] } });
    return operationsFor(ctx).filter((op) => op.id === 'focus.approve' || op.id === 'focus.feedback').map((op) => op.label(ctx));
  };
  expect(labels({})).toEqual(['enviar feedback…', 'aprovar e mergear']);
  expect(labels({ onApprove: ['createTasks'], result: PENDING })).toEqual(['enviar feedback…', 'criar issues']);
  expect([labels(BLOCKED), labels({ merge: MERGING }), labels({ merge: CHECKS })]).toEqual([[], [], ['enviar feedback…']]);
});

test('rememberedMethods sends each repository\'s last pick, a GitLab subgroup\'s too, and drops what is no method (#1240)', () => {
  localStorage.setItem(MERGE_METHOD_KEY, JSON.stringify({ 'acme/app': 'rebase', 'acme/docs': 'fast', 'group/sub': 'squash' }));
  expect(rememberedMethods(['acme/app', 'acme/app', 'acme/docs', 'group/sub/app', 'acme/new'])).toEqual({ 'acme/app': 'rebase', 'group/sub/app': 'squash' });
});

test('one PR left to merge reads the same with a list of one (#1240)', () => {
  box({ prs: openPr(APP_PR) });
  expect(list()).toEqual(['#517app']);
});
