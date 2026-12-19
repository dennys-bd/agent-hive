import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Settings } from '@/components/settings/Settings';
import { useFlowTemplate } from '@/hooks/use-flow-template';
import { resetRepositories } from '@/hooks/use-repositories';
import { setLanguage, t, tPlural } from '@/i18n';
import { draftFrom } from '@/lib/settings-form';
import { parseConfig } from '../../src/config';
import type { Flow, SettingsBody, SettingsInfo, State, Task } from '../../src/types';
import { combConfig, GITHUB_ENTRY } from '../fakes';

// "+ fluxo" in Settings › fluxo (#368): a template added, put in the place of a flow, and the tasks a replace moves
const FEATURE: Flow = {
  name: 'feature', stages: [{ name: 'Triage', from: { board: ['Ready'] }, prompt: 'x' }, { name: 'Dev', from: { board: ['Doing'] }, prompt: 'x' }],
  transitions: [{ from: 'Triage', to: 'Dev', when: 'done' }, { from: 'Dev', to: 'end', when: 'done' }],
};
const BUG: Flow = { name: 'bug', stages: [{ name: 'Fix', from: {}, prompt: 'x' }], transitions: [{ from: 'Fix', to: 'end', when: 'done' }] };
const ENTERING: Flow = { ...BUG, transitions: [{ from: 'Fix', to: 'Dev', when: 'done' }] };
const infoWith = (flows: Flow[]): SettingsInfo => ({
  configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }],
  config: parseConfig(combConfig({ flows, sources: [{ ...GITHUB_ENTRY, switchAt: 'Dev', taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'feature' } }, rules: [] } }] })),
});
const task = (id: string, stage: string): Task => ({ item: { itemId: `board:${id}`, id, title: `T${id}`, body: '', url: '', source: 'board' }, stage, boardColumn: 'Ready', auto: true });
// the page reads only the tasks of the State here
const stateOf = (tasks: Task[]): State => ({ tasks, activities: [], workers: [] }) as unknown as State;

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url.startsWith('/settings/projects')) return json([{ number: GITHUB_ENTRY.number, title: 'One', url: '' }]);
  if (url.startsWith('/settings/source-columns')) return json(['Ready', 'Doing', 'Plan', 'Done']);
  return json(url === '/repositories' ? [] : {});
});
beforeEach(() => { setLanguage('pt'); resetRepositories(); fetchMock.mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

const posted = (): SettingsBody | undefined => {
  const call = fetchMock.mock.calls.find(([url]) => url === '/settings');
  return call && (JSON.parse(String(call[1]?.body)) as SettingsBody);
};
const button = (name: string) => screen.getByRole('button', { name });
async function openDialog(user: UserEvent, flows: Flow[], tasks: Task[] = []): Promise<void> {
  render(<Settings info={infoWith(flows)} state={stateOf(tasks)} onSaved={vi.fn()} />);
  await user.click(button(t('settings.section.flow')));
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/settings/source-columns'))).toBe(true));
  await user.click(button(t('settings.flows.add')));
}
const save = (user: UserEvent) => user.click(button(t('settings.save')));
const replaceRadio = () => screen.getByRole('radio', { name: t('template.target.replace') });

test('adding delivery opens its tab, numbers the stage another flow has, and the save sends both flows (#368)', async () => {
  const user = userEvent.setup();
  await openDialog(user, [FEATURE]);
  expect(screen.getByLabelText(t('settings.flows.newName'))).toHaveValue('delivery');
  expect(screen.getByText(tPlural('template.target.renamed', 1, { list: 'Dev 2' }))).toBeInTheDocument();
  await user.click(button(t('template.add')));
  expect(screen.getByRole('radio', { name: 'delivery' })).toHaveAttribute('aria-checked', 'true');
  await save(user);
  await waitFor(() => expect(posted()).toBeDefined());
  expect(posted()!.flows!.map((f) => [f.name, f.stages.map((s) => s.name)])).toEqual([['feature', ['Triage', 'Dev']], ['delivery', ['Spec', 'Plan', 'Dev 2', 'CI', 'In Review', 'Done']]]);
  expect(posted()!.stageMoves).toBeUndefined();
});

test('discarding a flow added from the newFlow view does not open the dialog again (#368)', async () => {
  const user = userEvent.setup();
  render(<Settings info={infoWith([FEATURE])} state={stateOf([])} view={{ section: 'flow', newFlow: true }} onSaved={vi.fn()} />);
  await waitFor(() => expect(button(t('template.add'))).toBeEnabled());
  await user.click(button(t('template.add')));
  await user.click(button(t('settings.cancel')));
  await user.click(button(t('settings.discard.confirm')));
  expect(screen.queryByRole('radio', { name: 'delivery' })).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a name a flow has takes a number, and the dialog\'s cancel and Escape leave the draft as it was (#368)', async () => {
  const user = userEvent.setup();
  await openDialog(user, [FEATURE, { ...BUG, name: 'delivery' }]);
  expect(screen.getByLabelText(t('settings.flows.newName'))).toHaveValue('delivery 2');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(button(t('settings.save'))).toBeDisabled(); // Settings is still there, with nothing to save
  await user.click(button(t('settings.flows.add')));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('template.cancel') }));
  expect(screen.queryByRole('radio', { name: 'delivery 2' })).not.toBeInTheDocument();
});

test('replacing asks where the tasks of each stage that goes are to go, and the save sends the answer (#368)', async () => {
  const user = userEvent.setup();
  await openDialog(user, [FEATURE, BUG], [task('1', 'Triage'), task('2', 'Triage'), task('3', 'Dev')]);
  await user.click(replaceRadio());
  expect(screen.getByText(`${t('template.target.keeps')} · ${tPlural('template.target.tasks', 3, { n: 3 })}`)).toBeInTheDocument();
  await user.click(button(t('template.continue')));
  expect(screen.getByRole('dialog', { name: t('template.move.title') })).toBeInTheDocument();
  expect(screen.getByText('#1 T1 · #2 T2')).toBeInTheDocument();
  expect(screen.getByText(new RegExp(t('template.move.kept', { list: 'Dev' })))).toBeInTheDocument();
  const pick = screen.getByRole('combobox', { name: t('template.move.label', { stage: 'Triage' }) });
  expect(pick).toHaveTextContent('Spec');
  await user.click(pick);
  await user.click(screen.getByRole('option', { name: 'Done' }));
  expect(screen.getByText(t('template.move.deletes', { stage: 'Done', after: '12h' }))).toBeInTheDocument();
  await user.click(screen.getByRole('combobox', { name: t('template.move.label', { stage: 'Triage' }) }));
  await user.click(screen.getByRole('option', { name: 'Plan' }));
  await user.click(button(t('template.back')));
  await user.click(button(t('template.continue')));
  expect(screen.getByRole('combobox', { name: t('template.move.label', { stage: 'Triage' }) })).toHaveTextContent('Plan');
  await user.click(button(t('template.replace')));
  await save(user);
  await waitFor(() => expect(posted()).toBeDefined());
  expect(posted()!.stageMoves).toEqual({ Triage: 'Plan' });
  expect(posted()!.flows!.map((f) => f.name)).toEqual(['feature', 'bug']);
  expect(posted()!.sources![0].switchAt).toBe('Dev');
});

test('a template added after a stage is deleted by hand numbers that name (#368)', () => {
  const PLAN: Flow = { ...BUG, name: 'plans', stages: [...BUG.stages, { name: 'Plan', from: {}, prompt: 'x' }], transitions: [] };
  const draft = draftFrom(infoWith([FEATURE, PLAN]));
  const cut = { ...draft, stages: draft.stages.filter((s) => s.name !== 'Plan') };
  const input = { draft: cut, open: cut.flows[0].id, columns: { [cut.sources[0].id]: [] }, savedFlow: (id: string) => [FEATURE, PLAN][draft.flows.findIndex((f) => f.id === id)], tasks: [] as Task[], onApply: vi.fn() };
  expect(renderHook(() => useFlowTemplate(input)).result.current.renamed).toEqual(['Plan 2', 'Dev 2']);
  const gone = { ...input, savedFlow: () => undefined, tasks: [task('1', 'Plan')] }; // its flow was removed too
  expect(renderHook(() => useFlowTemplate(gone)).result.current.renamed).toEqual(['Plan 2', 'Dev 2']);
});

test('a replace whose stages that go hold no task applies at once (#368)', async () => {
  const user = userEvent.setup();
  await openDialog(user, [FEATURE], [task('3', 'Dev')]);
  await user.click(replaceRadio());
  await user.click(button(t('template.replace')));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await save(user);
  await waitFor(() => expect(posted()?.stageMoves).toEqual({ Triage: 'Spec' }));
});

test('a flow another flow enters is not replaced, and the transition is named; the empty flow is only added (#368)', async () => {
  const user = userEvent.setup();
  await openDialog(user, [FEATURE, ENTERING]);
  await user.click(replaceRadio());
  expect(screen.getByRole('alert')).toHaveTextContent(/^bug · Fix → Dev entra neste fluxo/);
  expect(button(t('template.replace'))).toBeDisabled();
  await user.click(screen.getByRole('button', { name: new RegExp(`^${t('template.blank')}`) }));
  expect(screen.queryByRole('radio', { name: t('template.target.replace') })).not.toBeInTheDocument();
  expect(button(t('template.add'))).toBeDisabled(); // no name yet, and nothing scolds it
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
