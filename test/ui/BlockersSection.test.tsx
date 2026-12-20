import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from '@/lib/toast';
import { beforeEach, expect, test, vi } from 'vitest';
import { BlockersSection, blockersSummary } from '@/components/BlockersSection';
import { setLanguage } from '@/i18n';
import { editBlocker } from '@/lib/blockers-api';
import { CreateTargetsContext, HIVE_ONLY } from '@/lib/create-targets';
import { initialState } from '../../src/orchestrator';
import type { BlockerRef, ItemBlockers, SourceConfig, State, Task } from '../../src/types';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/lib/blockers-api', () => ({ editBlocker: vi.fn(), findBlockerCandidates: vi.fn(async () => []) }));
const edit = vi.mocked(editBlocker);

const WORK: SourceConfig = {
  name: 'work', qualifyId: false, type: 'github', owner: 'acme', number: 6, filter: [],
  taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'main' } }, rules: [] }, epics: 'show', epicFollows: 'aheadThenBehind', switchAt: 'fila', epicDeleteActivity: false,
};
const SPRINT: SourceConfig = {
  name: 'sprint', qualifyId: false, type: 'clickup', team: '9001', scope: { space: '701', folders: [], list: '901' }, createList: '901', filter: [],
  taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'main' } }, rules: [] }, epics: 'run', epicFollows: 'behind', switchAt: 'fila', subtasks: true,
};
// The Dashboard's comb.sources (#810): the section reads its task's source type from them
const show = (task: Task, state: State) =>
  render(<CreateTargetsContext.Provider value={{ ...HIVE_ONLY, configs: [WORK, SPRINT] }}><BlockersSection task={task} state={state} /></CreateTargetsContext.Provider>);

const NONE: ItemBlockers = { blockedBy: [], blocking: [] };
const RELATIONS: ItemBlockers = {
  blockedBy: [{ id: '451', title: 'Dock layout primitives', state: 'closed' }, { id: '503', title: 'Search across tasks', state: 'open' }],
  blocking: [{ id: 'other/lib#98', title: 'Distribution', state: 'open' }],
};
const gh = (id: string, stage: string, blockers?: ItemBlockers): Task => ({
  item: { itemId: `work:PVTI_${id}`, id, title: `T${id}`, body: '', url: '', source: 'work', ...(blockers ? { blockers } : {}) },
  stage, boardColumn: '', auto: false,
});
const HIVE_TASK: Task = { item: { itemId: 'local:1', id: 'HIVE-1', title: 'Local', body: '', url: '' }, stage: 'dev', boardColumn: '', created: true, auto: false };
const TASK = gh('12', 'dev', RELATIONS);
const stateOf = (...tasks: Task[]): State => ({ ...initialState(0), tasks });
const section = (): HTMLElement => screen.getByRole('group', { name: 'relacionamentos' });
const cells = (): string[][] =>
  [...section().querySelectorAll('[data-slot="blocker-row"]')].map((row) => [...row.querySelectorAll('span')].map((s) => s.textContent ?? ''));
const NOTE = 'são as dependências da tarefa na source (GitHub, Jira). a tarefa bloqueada não inicia até o bloqueio fechar.';

beforeEach(() => {
  setLanguage('pt');
  edit.mockReset();
  edit.mockResolvedValue(NONE);
  vi.mocked(toast.error).mockClear();
});

test('one row per relation, blocked-by first: the kind, the id, the title and fechada, the flow stage of the task it names, or aberta (#57)', () => {
  // #98 of this repository is in the flow, but the ref names other/lib#98: no task, so aberta
  show(TASK, stateOf(TASK, gh('503', 'spec'), gh('98', 'plan')));
  expect(cells()).toEqual([
    ['bloqueada por', '#451', 'Dock layout primitives', 'fechada'],
    ['bloqueada por', '#503', 'Search across tasks', 'spec'],
    ['bloqueia', 'other/lib#98', 'Distribution', 'aberta'],
  ]);
  expect(screen.getByTitle('Dock layout primitives')).toHaveClass('truncate');
  expect(within(section()).getByText(NOTE)).toHaveClass('sr-only');
});

test('× removes the relation through the API with its row\'s kind and id (#57)', async () => {
  const user = userEvent.setup();
  show(TASK, stateOf(TASK));
  await user.click(screen.getByRole('button', { name: 'remover #451' }));
  await user.click(screen.getByRole('button', { name: 'remover other/lib#98' }));
  expect(edit.mock.calls).toEqual([
    ['work', 'work:PVTI_12', { action: 'remove', kind: 'blockedBy', ref: '451' }],
    ['work', 'work:PVTI_12', { action: 'remove', kind: 'blocking', ref: 'other/lib#98' }],
  ]);
});

test('no relations: only the header, + adicionar and the note (#57)', () => {
  show(gh('12', 'dev', NONE), stateOf());
  expect(cells()).toEqual([]);
  expect(section().querySelector('summary')).toHaveTextContent('relacionamentos');
  expect(within(section()).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['sobre esta seção', '+ adicionar']);
  expect(within(section()).getByText(NOTE)).toBeInTheDocument();
});

test('a GitHub item and a hive task show the section; a source item with no relations read does not (#57)', () => {
  const hive = show(HIVE_TASK, stateOf(HIVE_TASK));
  expect(section()).toBeInTheDocument();
  hive.unmount();
  const bare = gh('12', 'dev');
  show(bare, stateOf(bare));
  expect(screen.queryByRole('group', { name: 'relacionamentos' })).not.toBeInTheDocument();
});

test('a refusal shows the code\'s copy inline and no toast; any other failure reads Erro inesperado; the next edit clears it (#57)', async () => {
  const user = userEvent.setup();
  edit.mockRejectedValueOnce(Object.assign(new Error('the two items would wait on each other, directly or through others'), { status: 409, code: 'blockers.cycle' }));
  edit.mockRejectedValueOnce(new Error('Failed to fetch'));
  show(TASK, stateOf(TASK));
  await user.click(screen.getByRole('button', { name: 'remover #451' }));
  expect(await within(section()).findByRole('alert')).toHaveTextContent('as duas tarefas ficariam esperando uma pela outra, direto ou por meio de outras');
  await user.click(screen.getByRole('button', { name: 'remover #503' }));
  expect(await within(section()).findByText('Erro inesperado')).toHaveClass('text-destructive');
  await user.click(screen.getByRole('button', { name: 'remover #451' }));
  await waitFor(() => expect(within(section()).queryByRole('alert')).not.toBeInTheDocument());
  expect(toast.error).not.toHaveBeenCalled();
});

test('+ adicionar opens the add row with the field focused; a refused add keeps it open with the error, one that lands closes it (#57)', async () => {
  const user = userEvent.setup();
  edit.mockRejectedValueOnce(Object.assign(new Error('no such issue or task to relate'), { status: 404, code: 'blockers.unknownRef' }));
  show(TASK, stateOf(TASK));
  await user.click(screen.getByRole('button', { name: '+ adicionar' }));
  expect(screen.getByRole('combobox', { name: '#número ou título…' })).toHaveFocus();
  expect(screen.queryByRole('button', { name: '+ adicionar' })).not.toBeInTheDocument();
  await user.keyboard('#99{Enter}');
  expect(await within(section()).findByRole('alert')).toHaveTextContent('nenhuma issue ou tarefa com esse id');
  expect(screen.getByRole('combobox', { name: '#número ou título…' })).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('combobox', { name: '#número ou título…' })).not.toBeInTheDocument());
  expect(edit.mock.calls.map(([, , change]) => change)).toEqual([
    { action: 'add', kind: 'blockedBy', ref: '99' }, { action: 'add', kind: 'blockedBy', ref: '99' },
  ]);
  expect(screen.getByRole('button', { name: '+ adicionar' })).toBeInTheDocument();
});

test('an inherited blocker reads as one line under the task\'s own rows, with its ancestor and no remove button (#424)', () => {
  const held: Task = { ...TASK, item: { ...TASK.item, inheritedBlockedBy: [{ id: '40', via: '7' }] } };
  show(held, stateOf(held));
  expect(cells()).toHaveLength(3); // the editable rows stay the task's own relations
  expect(within(section()).getByText('bloqueada por #40 (via #7)')).toHaveClass('text-muted-foreground');
  expect(screen.queryByRole('button', { name: /#40/ })).not.toBeInTheDocument();
});

test('a 400 badRequest names the forms of the task\'s own source type, and a task id alone on a hive task (#810)', async () => {
  const user = userEvent.setup();
  const badRequest = () => Object.assign(new Error('"x" is no ref: write 12, #12, owner/repo#12 or a task id'), { status: 400, code: 'blockers.badRequest' });
  edit.mockRejectedValueOnce(badRequest());
  const github = show(TASK, stateOf(TASK));
  await user.click(screen.getByRole('button', { name: 'remover #451' }));
  expect(await within(section()).findByRole('alert')).toHaveTextContent('escreva 12, #12, owner/repo#12 ou o id de uma tarefa');
  github.unmount();
  const local: Task = { ...HIVE_TASK, item: { ...HIVE_TASK.item, blockers: { blockedBy: [{ id: 'HIVE-2', title: 'T2', state: 'open' }], blocking: [] } } };
  edit.mockRejectedValueOnce(badRequest());
  show(local, stateOf(local));
  await user.click(screen.getByRole('button', { name: 'remover HIVE-2' }));
  expect(await within(section()).findByRole('alert')).toHaveTextContent(/^escreva o id de uma tarefa$/);
});

const ref = (id: string, state: BlockerRef['state'] = 'open'): BlockerRef => ({ id, title: `T${id}`, state });

test('the closed line counts open refs only: the open blocked-by and every inherited one, or não está bloqueada, then the open blocks (#958)', () => {
  expect(blockersSummary({})).toBe('não está bloqueada');
  expect(blockersSummary({ blockers: NONE })).toBe('não está bloqueada');
  expect(blockersSummary({ blockers: { blockedBy: [ref('1', 'closed')], blocking: [ref('2', 'closed')] } })).toBe('não está bloqueada');
  expect(blockersSummary({ blockers: RELATIONS })).toBe('bloqueada por #503 · bloqueia other/lib#98');
  expect(blockersSummary({ blockers: { blockedBy: [ref('158')], blocking: [] }, inheritedBlockedBy: [{ id: '12', via: '7' }] })).toBe('bloqueada por #158, #12 (via #7)');
  expect(blockersSummary({ blockers: NONE, inheritedBlockedBy: [{ id: '12', via: '7' }] })).toBe('bloqueada por #12 (via #7)');
  expect(blockersSummary({ blockers: { blockedBy: [], blocking: [ref('171'), ref('169')] } })).toBe('não está bloqueada · bloqueia #171, #169');
  setLanguage('en');
  expect(blockersSummary({ blockers: RELATIONS })).toBe('blocked by #503 · blocks other/lib#98');
  expect(blockersSummary({ blockers: NONE })).toBe('not blocked');
});

test('relacionamentos is a details closed by default; its summary reads the line and is described by the note (#958)', () => {
  show(TASK, stateOf(TASK));
  const details = section() as HTMLDetailsElement;
  expect(details.open).toBe(false);
  const summary = details.querySelector('summary')!;
  expect(summary).toHaveTextContent('bloqueada por #503 · bloqueia other/lib#98');
  expect(document.getElementById(summary.getAttribute('aria-describedby')!)).toHaveTextContent(NOTE);
});

test('a ClickUp task adds a blocker by CU-<id>, by custom id and by URL, and removes one by the id it shows (#1255)', async () => {
  const user = userEvent.setup();
  const held: Task = {
    item: {
      itemId: 'sprint:86abc', id: 'CU-86abc', title: 'Pager', body: '', url: 'https://app.clickup.com/t/86abc', source: 'sprint',
      blockers: { blockedBy: [{ id: 'CU-86old', title: 'Old pager', state: 'open' }], blocking: [] },
    },
    stage: 'dev', boardColumn: '', auto: false,
  };
  show(held, stateOf(held));
  expect(cells()).toEqual([['bloqueada por', 'CU-86old', 'Old pager', 'aberta']]);
  const refs = ['CU-86new', 'WEB-7', 'https://app.clickup.com/t/86new'];
  for (const ref of refs) {
    await user.click(screen.getByRole('button', { name: '+ adicionar' }));
    await user.keyboard(`${ref}{Enter}`);
    await screen.findByRole('button', { name: '+ adicionar' });
  }
  await user.click(screen.getByRole('button', { name: 'remover CU-86old' }));
  expect(edit.mock.calls).toEqual([
    ...refs.map((ref) => ['sprint', 'sprint:86abc', { action: 'add', kind: 'blockedBy', ref }]),
    ['sprint', 'sprint:86abc', { action: 'remove', kind: 'blockedBy', ref: 'CU-86old' }],
  ]);
});
