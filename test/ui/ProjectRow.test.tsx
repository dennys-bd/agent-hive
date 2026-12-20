import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from '@/lib/toast';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProjectTable } from '@/components/ProjectTable';
import { CreateTargetsContext, HIVE_ONLY } from '@/lib/create-targets';
import { resetViewState } from '@/lib/view-state';
import type { BlockerRef, ItemField, ProjectItem, ProjectView, Task } from '../../src/types';
import { ALL, fetchMock, jsonRes, numbers, renderTable, resetProjectTest, rowOf, SOURCE, state, TASK, VIEW } from './project-harness';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));

beforeEach(resetProjectTest);
afterEach(() => vi.unstubAllGlobals());

// A row's cells in the harness's ALL order, then the action
const CELLS = ['issue', 'status', 'Priority', 'labels', 'resp.', 'Estimate', 'Target', 'Progress', 'Sprint', 'PR', 'action'];
const hasCaret = (id: string, column: string): boolean =>
  within(rowOf(id)).getAllByRole('cell')[CELLS.indexOf(column)].querySelector('[data-slot="field-cell"] svg') !== null;

test('every editable cell is a field cell with the ⌄: status, labels, resp. and the project fields; the PR cell and a read-only field have none (#60)', async () => {
  renderTable();
  await screen.findByText('3 de 3');
  for (const column of ['status', 'Priority', 'labels', 'resp.', 'Estimate', 'Target', 'Sprint']) expect(hasCaret('#12', column), column).toBe(true);
  for (const column of ['Progress', 'PR']) expect(hasCaret('#12', column), column).toBe(false);
});

test('a label toggled in the labels popover posts the whole new set to the fields route and the answer\'s row replaces the row (#60)', async () => {
  const user = userEvent.setup();
  const labels: ItemField = { name: 'Labels', type: 'labels', value: ['bug'], options: ['bug', 'docs'] };
  const written: ProjectItem = { ...VIEW.items[0], labels: ['bug', 'docs'] };
  fetchMock.mockImplementation(async (input, init) => {
    if (init?.method === 'POST') return jsonRes({ fields: [], row: written });
    return jsonRes(String(input).endsWith('/fields') ? { fields: [labels] } : VIEW);
  });
  renderTable();
  await screen.findByText('3 de 3');
  await user.click(within(rowOf('#12')).getByRole('button', { name: 'editar Labels' }));
  await user.click(await screen.findByRole('checkbox', { name: 'docs' }));
  await waitFor(() => expect(within(rowOf('#12')).getByText('docs')).toBeInTheDocument());
  expect(fetchMock).toHaveBeenCalledWith('/sources/roadmap/items/roadmap%3APVTI_12/fields', expect.objectContaining({ method: 'POST', body: JSON.stringify({ field: 'Labels', value: ['bug', 'docs'] }) }));
});

const open = (id: string, title: string): BlockerRef => ({ id, title, state: 'open' });
const closed = (id: string, title: string): BlockerRef => ({ id, title, state: 'closed' });
// #12 is blocked by a closed #521 and an open #274, in GitHub's order; #3 by nothing; #40's relations were never read
const BLOCKED: ProjectView = {
  ...VIEW, items: [{ ...VIEW.items[0], blockedBy: [closed('521', 'Old pager'), open('274', 'Dock layout')] }, { ...VIEW.items[1], blockedBy: [] }, VIEW.items[2]],
};
const CELL = 'editar bloqueada por';
const FIELD = '#número ou título…';
const BLOCKERS_PATH = '/sources/roadmap/items/roadmap%3APVTI_12/blockers';
const cell12 = (): HTMLElement => within(rowOf('#12')).getByRole('button', { name: CELL });
// The blocked-by column shown; a blockers write answered by `write`, the add row's search by nothing, any other read by the view
function showBlockedBy(view: ProjectView, write: () => Response = () => jsonRes({ ok: true })): void {
  resetViewState({ projectViews: { roadmap: { groupBy: null, collapsed: [], columns: [...ALL, 'blockedBy'], blockedByShown: true } } });
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input).includes('/blockers/candidates')) return jsonRes({ candidates: [] });
    return init?.method === 'POST' ? write() : jsonRes(view);
  });
}
const posted = (): [string, unknown][] => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([input, init]) => [String(input), init?.body]);

test('the blocked-by cell shows the open refs first in foreground, the closed ones in muted with · fechada, the whole list as its title; — with none or never read; 112px with its own divider (#61)', async () => {
  showBlockedBy(BLOCKED);
  renderTable();
  await screen.findByText('3 de 3');
  expect(within(cell12()).getByText('#274')).toHaveClass('text-foreground');
  expect(within(cell12()).getByText('#521 · fechada')).toHaveClass('text-muted-foreground');
  expect(within(cell12()).getByTitle('#274, #521 · fechada')).toHaveTextContent('#274, #521 · fechada');
  expect(cell12().querySelector('svg')).not.toBeNull(); // the ⌄ of an editable cell
  for (const id of ['#3', '#40']) expect(within(rowOf(id)).getByRole('button', { name: CELL })).toHaveTextContent(/^—$/);
  expect(screen.getAllByRole('row')[0].style.gridTemplateColumns.split(' ').slice(-3)).toEqual(['112px', '104px', '150px']);
  expect(screen.getByRole('separator', { name: 'redimensionar bloqueada por' })).toBeInTheDocument();
});

test('the blocked-by header sorts by the first ref the cell shows; another repository\'s ref sorts last (#61)', async () => {
  const user = userEvent.setup();
  showBlockedBy({
    ...VIEW, items: [
      { ...VIEW.items[0], blockedBy: [closed('521', 'Old pager'), open('274', 'Dock layout')] },
      { ...VIEW.items[1], blockedBy: [open('other/lib#3', 'Lib')] },
      { ...VIEW.items[2], blockedBy: [open('7', 'Pager')] },
    ],
  });
  renderTable();
  await screen.findByText('3 de 3');
  await user.click(screen.getByRole('button', { name: /^bloqueada por/ }));
  expect(numbers()).toEqual(['#40', '#12', '#3']); // 7, 274 (the open one, shown first), then other/lib#3
});

test('× in the popover removes the ref through the blockers route and the row shows the answer at once, with no reload of the view (#61)', async () => {
  const user = userEvent.setup();
  showBlockedBy(BLOCKED, () => jsonRes({ blockers: { blockedBy: [open('274', 'Dock layout')], blocking: [] } }));
  renderTable();
  await screen.findByText('3 de 3');
  await user.click(cell12());
  const popover = await screen.findByRole('dialog', { name: 'bloqueada por' });
  expect(within(popover).getAllByRole('button', { name: /^remover/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['remover #274', 'remover #521']);
  await user.click(within(popover).getByRole('button', { name: 'remover #521' }));
  await waitFor(() => expect(cell12()).toHaveTextContent(/^#274$/));
  expect(posted()).toEqual([[BLOCKERS_PATH, JSON.stringify({ action: 'remove', kind: 'blockedBy', ref: '521' })]]);
  expect(fetchMock.mock.calls.filter(([input]) => String(input) === '/sources/roadmap/project')).toHaveLength(1);
});

test('the popover\'s add row has the field focused and no kind select; a typed #99 posts an add, the row shows the answer, the field empties and the popover stays (#61)', async () => {
  const user = userEvent.setup();
  const after = { blockedBy: [closed('521', 'Old pager'), open('274', 'Dock layout'), open('99', 'Search')], blocking: [] };
  showBlockedBy(BLOCKED, () => jsonRes({ blockers: after }));
  renderTable({ configs: [SOURCE] });
  await screen.findByText('3 de 3');
  await user.click(cell12());
  expect(await screen.findByRole('combobox', { name: FIELD })).toHaveFocus();
  expect(screen.queryByRole('combobox', { name: 'tipo' })).not.toBeInTheDocument();
  await user.keyboard('#99{Enter}');
  await waitFor(() => expect(cell12()).toHaveTextContent('#274, #99, #521 · fechada'));
  expect(posted()).toEqual([[BLOCKERS_PATH, JSON.stringify({ action: 'add', kind: 'blockedBy', ref: '99' })]]);
  expect(screen.getByRole('combobox', { name: FIELD })).toHaveValue('');
  expect(screen.getByRole('dialog', { name: 'bloqueada por' })).toBeInTheDocument();
});

test('a refusal shows its blockers copy inside the popover, no toast, and the row stays; Escape closes only the popover (#61)', async () => {
  const user = userEvent.setup();
  const onOpenIssue = vi.fn();
  showBlockedBy(BLOCKED, () => jsonRes({ error: 'the two items would wait on each other, directly or through others', code: 'blockers.cycle' }, 409));
  renderTable({ onOpenIssue, configs: [SOURCE] });
  await screen.findByText('3 de 3');
  await user.click(cell12());
  await user.keyboard('#40{Enter}');
  const popover = screen.getByRole('dialog', { name: 'bloqueada por' });
  expect(await within(popover).findByRole('alert')).toHaveTextContent('as duas tarefas ficariam esperando uma pela outra, direto ou por meio de outras');
  expect(cell12()).toHaveTextContent('#274, #521 · fechada');
  expect(toast.error).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'bloqueada por' })).not.toBeInTheDocument());
  expect(onOpenIssue).not.toHaveBeenCalled();
});

test('the task column reads {flow} · {stage} › for a task in a flow and sem fluxo › for one outside, the whole label in its title; a click goes to the task (#583)', async () => {
  const user = userEvent.setup();
  const onGoTo = vi.fn();
  const outside: Task = { item: { itemId: 'local:1', id: 'HIVE-1', title: 'Issue 3', body: '', url: '', origin: 'roadmap:PVTI_3' }, boardColumn: '', auto: false, created: true };
  renderTable({ onGoTo, tasks: [TASK, outside] });
  await screen.findByText('3 de 3');
  const inFlow = within(rowOf('#12')).getByRole('button', { name: 'main · dev ›' });
  expect(inFlow).toHaveAttribute('title', 'main · dev ›');
  await user.click(within(rowOf('#3')).getByRole('button', { name: 'sem fluxo ›' }));
  await user.click(inFlow);
  expect(onGoTo.mock.calls).toEqual([['local:1'], ['roadmap:PVTI_12']]);
});

test('+ tarefa on every row with no task, in or out of the filter; a click posts /tasks with no stage and source hive, and the row neither goes to a task nor opens its issue (#583)', async () => {
  const user = userEvent.setup();
  const onGoTo = vi.fn();
  const onOpenIssue = vi.fn();
  fetchMock.mockImplementation(async (input) => (String(input).endsWith('/project') ? jsonRes(VIEW) : jsonRes({ id: 'HIVE-1', itemId: 'local:1' }, 201)));
  renderTable({ onGoTo, onOpenIssue });
  await screen.findByText('3 de 3');
  expect(within(rowOf('#12')).queryByRole('button', { name: '+ tarefa' })).not.toBeInTheDocument(); // a task: the cell is its task
  expect(within(rowOf('#40')).getByRole('button', { name: '+ tarefa' })).toBeInTheDocument(); // passes the filter, no task
  await user.click(within(rowOf('#3')).getByRole('button', { name: '+ tarefa' })); // kept out by the filter
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/tasks', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ title: 'Issue 3', body: 'body 3', auto: false, url: 'https://github.com/acme/r/issues/3', source: 'hive', origin: 'roadmap:PVTI_3' }),
  })));
  expect(onGoTo).not.toHaveBeenCalled();
  expect(onOpenIssue).not.toHaveBeenCalled();
});

test('with the hive source off no row offers + tarefa (#846, #583)', async () => {
  render(
    <CreateTargetsContext.Provider value={{ ...HIVE_ONLY, hiveSource: false }}>
      <ProjectTable state={state([TASK])} source={SOURCE} onGoTo={vi.fn()} onOpenIssue={vi.fn()} />
    </CreateTargetsContext.Provider>,
  );
  await screen.findByText('3 de 3');
  expect(screen.queryByRole('button', { name: '+ tarefa' })).toBeNull();
});
