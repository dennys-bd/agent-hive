import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Tour } from '@/components/tour/Tour';
import { factsOf, FINISHED, reached } from '@/components/tour/tour-steps';
import { resetRepositories } from '@/hooks/use-repositories';
import { setLanguage, t } from '@/i18n';
import { toast } from '@/lib/toast';
import { readView, resetViewState } from '@/lib/view-state';
import { parseConfig } from '../../src/config';
import { startingConfig } from '../../src/starting-config';
import type { Config, SettingsBody, SettingsInfo, State } from '../../src/types';
import { NEW_TOUR } from '../../src/view-state';
import { GITHUB_ENTRY } from '../fakes';

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

// The tour's flow step (#368) over the config a new home boots on: the pick, the dialog, and what each way out of it saves
const STARTING = startingConfig();
const [DELIVERY] = STARTING.comb.flows;
const WORKSPACE = { name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' };
const SOURCE = { ...GITHUB_ENTRY, switchAt: 'Spec', taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'delivery' } }, rules: [] } };
const withSource = (): Config => parseConfig({
  ...STARTING, auth: { github: 'cli' }, comb: { ...STARTING.comb, workspaces: [WORKSPACE], sources: [SOURCE], flows: [{ ...DELIVERY, stages: DELIVERY.stages.map((s) => (s.name === 'Spec' ? { ...s, from: { board: ['Ready', 'Waiting'] } } : s)) }] },
});

let refusal: string | undefined;
let columns: () => Promise<Response>;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const posts: SettingsBody[] = [];
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url.startsWith('/settings/source-columns')) return columns();
  if (url !== '/settings') return json([]);
  if (refusal !== undefined) return json({ error: refusal }, 400);
  posts.push(JSON.parse(String(init?.body)) as SettingsBody);
  return json({});
});
beforeEach(() => {
  setLanguage('pt');
  resetRepositories();
  posts.length = 0;
  refusal = undefined;
  columns = async () => json(['Ready', 'Waiting', 'Dev', 'Done']);
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(toast.error).mockClear();
  resetViewState({ tour: reached(NEW_TOUR, 'flow') });
});
afterEach(() => { vi.unstubAllGlobals(); resetViewState(); });

// App's side: the saved config, read again after each save as GET /settings/info answers it
function Host({ config, state }: { config: Config; state?: State }) {
  const [saved, setSaved] = useState(config);
  const info: SettingsInfo = { configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }], config: saved };
  const reload = async (): Promise<void> => { const last = posts.at(-1)!; setSaved(parseConfig({ ...saved, comb: { ...saved.comb, flows: last.flows, sources: last.sources } })); };
  const devTools = { info: undefined, known: { supported: false as const }, refresh: async () => undefined };
  return <Tour info={info} facts={factsOf(info, state, false)} agents={[]} tools={[]} onChecked={reload} devTools={devTools} />;
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const card = (n: number) => screen.queryByRole('dialog', { name: t('tour.step', { n, total: 7 }) });
const tuning = (template: string) => screen.queryByRole('dialog', { name: t('template.tour.title', { template }) });
const ready = () => waitFor(() => expect(button(t('tour.next'))).toBeEnabled());
async function openDialog(user: UserEvent): Promise<void> { await ready(); await user.click(button(t('tour.next'))); }
const from = (stage: string) => screen.getByRole('combobox', { name: t('template.sources.fromLabel', { stage, source: 'board' }) });

test('a pick saves the template in the place of the starting flow, and next twice goes on to the first task (#368)', async () => {
  const user = userEvent.setup();
  render(<Host config={parseConfig(STARTING)} />);
  expect(card(4)).toHaveTextContent(t('tour.flow.pick.title'));
  expect(button(/^delivery/)).toHaveAttribute('aria-current', 'true');
  await ready();
  await user.click(button(/^exploratory/));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(Object.keys(posts[0]).sort()).toEqual(['flows', 'prefix', 'sources']);
  expect(posts[0].flows!.map((f) => [f.name, f.stages.map((s) => s.name)])).toEqual([['exploratory', ['Dev', 'In Review', 'Done']]]);
  await openDialog(user);
  expect(tuning('exploratory')).toBeInTheDocument();
  await user.click(button(t('tour.next')));
  await waitFor(() => expect(card(5)).toHaveTextContent(t('tour.start.text', { stage: 'Dev' })));
  expect(posts).toHaveLength(1);
});

test('going through the step without changing anything saves nothing (#368)', async () => {
  const user = userEvent.setup();
  render(<Host config={parseConfig(STARTING)} />);
  await openDialog(user);
  await user.click(button(t('tour.next')));
  await waitFor(() => expect(card(5)).toBeInTheDocument());
  expect(posts).toEqual([]);
});

test('back saves the choices and keeps them for the next time the dialog opens (#368)', async () => {
  const user = userEvent.setup();
  render(<Host config={parseConfig(STARTING)} />);
  await openDialog(user);
  await user.click(screen.getByRole('switch', { name: 'Evaluate' }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(card(4)).toBeInTheDocument());
  expect(posts[0].flows![0].stages.map((s) => s.name)).toContain('Evaluate');
  await openDialog(user);
  expect(screen.getByRole('switch', { name: 'Evaluate' })).toHaveAttribute('aria-checked', 'true');
});

test('with a source, every column the flow read still feeds a stage, and switchAt and the entry follow it (#368)', async () => {
  const user = userEvent.setup();
  render(<Host config={withSource()} />);
  await ready();
  await user.click(button(/^exploratory/));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].flows![0].stages.map((s) => s.from)).toEqual([{ board: ['Ready', 'Waiting'] }, {}, {}]);
  expect([posts[0].sources![0].switchAt, posts[0].sources![0].taskProps.defaults.entry]).toEqual(['Dev', { flow: 'exploratory' }]);
});

test('when the columns cannot be read, the dialog says so and offers the ones the flow reads (#368)', async () => {
  const user = userEvent.setup();
  columns = async () => json({ error: 'sem acesso ao projeto' }, 502);
  render(<Host config={withSource()} />);
  await openDialog(user);
  expect(screen.getByRole('alert')).toHaveTextContent('sem acesso ao projeto');
  await user.click(from('Plan'));
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Ready', 'Waiting']);
});

test('skip tour applies the choices, an invalid delay as it last was valid (#368)', async () => {
  const user = userEvent.setup();
  render(<Host config={parseConfig(STARTING)} />);
  await openDialog(user);
  await user.click(screen.getByRole('switch', { name: 'CI' }));
  const after = screen.getByLabelText(t('template.done.after'));
  await user.clear(after);
  await user.type(after, '5dx');
  expect(button(t('tour.next'))).toBeDisabled();
  await user.click(button(t('tour.skip')));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const [flow] = posts[0].flows!;
  expect([flow.stages.some((s) => s.name === 'CI'), flow.stages.at(-1)!.after, readView('tour')]).toEqual([false, '5d', FINISHED]);
});

test('skip tour drops an invalid delay typed before another template was picked (#368)', async () => {
  const user = userEvent.setup();
  render(<Host config={parseConfig(STARTING)} />);
  await openDialog(user);
  const after = screen.getByLabelText(t('template.done.after'));
  await user.clear(after);
  await user.type(after, '5dx');
  await user.click(button(/^exploratory/));
  await user.click(button(t('tour.skip')));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect([posts[0].flows![0].name, posts[0].flows![0].stages.at(-1)!.after]).toEqual(['exploratory', '5d']);
  expect(toast.error).not.toHaveBeenCalled();
});

test('columns emptied before a save still go back to their last valid ones after it (#368)', async () => {
  const user = userEvent.setup();
  render(<Host config={withSource()} />);
  await openDialog(user);
  await user.click(screen.getByRole('switch', { name: 'Evaluate' }));
  await user.click(from('Spec')); // the only stage that reads columns
  for (const name of ['Ready', 'Waiting']) await user.click(screen.getByRole('option', { name }));
  await user.keyboard('{Escape}');
  expect(button(t('tour.next'))).toBeDisabled();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(posts).toHaveLength(1));
  await openDialog(user);
  await user.click(screen.getByRole('switch', { name: 'CI' }));
  await user.click(button(t('tour.skip')));
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1].flows![0].stages.some((s) => s.name === 'CI')).toBe(false);
  expect(posts.map((body) => body.flows![0].stages[0].from)).toEqual([{ board: ['Waiting'] }, { board: ['Waiting'] }]); // what it held before the last one went
  expect(toast.error).not.toHaveBeenCalled();
});

test('a refused save stays on the step with the server\'s words; on skip they are a toast (#368)', async () => {
  const user = userEvent.setup();
  render(<Host config={parseConfig(STARTING)} />);
  await ready();
  refusal = 'recusado';
  await user.click(button(/^exploratory/));
  await waitFor(() => expect(within(card(4)!).getByRole('alert')).toHaveTextContent('recusado'));
  expect(button(/^delivery/)).toHaveAttribute('aria-current', 'true');
  await openDialog(user);
  await user.click(screen.getByRole('switch', { name: 'CI' }));
  await user.click(button(t('tour.next')));
  await waitFor(() => expect(within(tuning('delivery')!).getByRole('alert')).toHaveTextContent('recusado'));
  await user.click(button(t('tour.skip')));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('recusado'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a Comb with a started task shows its flow and no catalog (#368)', async () => {
  const started = { activities: [{ kind: 'task' }] } as unknown as State;
  render(<Host config={parseConfig(STARTING)} state={started} />);
  expect(card(4)).toHaveTextContent(t('tour.flow.text'));
  expect(screen.queryByRole('group', { name: t('template.catalog') })).not.toBeInTheDocument();
});
