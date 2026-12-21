import { useRef, useState } from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Tour } from '@/components/tour/Tour';
import { factsOf, FINISHED, reached } from '@/components/tour/tour-steps';
import { type FlowPickState, useFlowPick } from '@/hooks/use-flow-pick';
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
const WORKSPACE = { name: 'hive', path: '/repo', env: {}, fork: null, nestedRepos: [], notNestedRepos: [], memoryCap: 4000, copyDocuments: false, variables: {}, benchmarkPrIn: 'worktree', machine: 'local', color: 'oklch(0.72 0.12 25)' };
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
function Host({ config, state, isSettingsOpen = false }: { config: Config; state?: State; isSettingsOpen?: boolean }) {
  const [saved, setSaved] = useState(config);
  const flowPick = useRef<FlowPickState>(undefined);
  const info: SettingsInfo = { configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }], config: saved };
  const reload = async (): Promise<void> => { const last = posts.at(-1)!; setSaved(parseConfig({ ...saved, comb: { ...saved.comb, flows: last.flows, sources: last.sources } })); };
  const telemetry = { info: { status: { state: 'disabled' as const, reason: 'no_key' as const }, stored: 0 }, isUnsaved: false, refresh: async () => undefined, choose: async () => undefined, erase: async () => undefined }; // #761: no question
  const devTools = { info: undefined, known: { supported: false as const }, refresh: async () => undefined };
  return isSettingsOpen ? null : <Tour flowPick={flowPick} info={info} facts={factsOf(info, state, false)} agents={[]} tools={[]} onChecked={reload} devTools={devTools} telemetry={telemetry} />;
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

test.each([false, true])('trying a template and coming back leaves the columns, switchAt and the entry as they were; Settings opened in between: %s (#368)', async (opensSettings) => {
  const user = userEvent.setup();
  const host = (isOpen: boolean) => <Host config={withSource()} isSettingsOpen={isOpen} />;
  const { rerender } = render(host(false));
  await ready();
  for (const [n, name] of [[1, 'exploratory'], [2, 'delivery']] as const) {
    await user.click(button(new RegExp(`^${name}`)));
    await waitFor(() => expect(posts).toHaveLength(n));
    await ready();
    if (opensSettings) { rerender(host(true)); rerender(host(false)); await ready(); }
  }
  expect(posts[1].flows![0].stages.filter((s) => (s.from.board?.length ?? 0) > 0).map((s) => [s.name, s.from])).toEqual([['Spec', { board: ['Ready', 'Waiting'] }]]);
  expect([posts[1].sources![0].switchAt, posts[1].sources![0].taskProps.defaults.entry]).toEqual(['Spec', { flow: 'delivery' }]);
});

test('opening Settings keeps the choices saved in the dialog, and the next save takes the default agent and the prefix changed there (#368)', async () => {
  const infoOf = (config: Config): SettingsInfo => ({ configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }], config });
  const savedBy = (config: Config): Config => { const last = posts.at(-1)!; return parseConfig({ ...config, comb: { ...config.comb, flows: last.flows, sources: last.sources } }); };
  const kept = { current: undefined };
  const open = (config: Config) => renderHook(({ info }) => useFlowPick(info, async () => undefined, kept), { initialProps: { info: infoOf(config) } });
  const first = open(withSource());
  await waitFor(() => expect(first.result.current.isBusy).toBe(false));
  act(() => { const { rows, options, choices } = first.result.current; choices.setSource('delivery', rows[0].id, { ...options.sources[rows[0].id], columns: { spec: { from: ['Ready'] }, plan: { from: ['Waiting'] } } }); });
  await act(async () => { await first.result.current.apply(); });
  expect(posts).toHaveLength(1);
  const saved = savedBy(withSource());
  first.rerender({ info: infoOf(saved) });
  first.unmount();
  const second = open({ ...saved, defaultAgent: 'codex', comb: { ...saved.comb, prefix: 'OTHER' } });
  await waitFor(() => expect(second.result.current.isBusy).toBe(false));
  await act(async () => { await second.result.current.apply(); });
  expect(posts).toHaveLength(1);
  act(() => { second.result.current.choices.setSwitches({ evaluate: true }); });
  await act(async () => { await second.result.current.apply(); });
  expect(posts[1].prefix).toBe('OTHER');
  const stages = posts[1].flows![0].stages;
  expect(stages.find((s) => s.name === 'Plan')?.from).toEqual({ board: ['Waiting'] });
  expect(stages.find((s) => s.judge)?.judge?.agent).toBe('codex');
});

test('a source added elsewhere while the step is open is kept by the next pick (#368)', async () => {
  const infoOf = (config: Config): SettingsInfo => ({ configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }], config });
  const { result, rerender } = renderHook(({ info }) => useFlowPick(info, async () => undefined), { initialProps: { info: infoOf(parseConfig(STARTING)) } });
  rerender({ info: infoOf(withSource()) });
  await act(() => result.current.choose('exploratory'));
  expect(posts[0].sources!.map((source) => source.name)).toEqual(['board']);
});

test('a change made elsewhere keeps the last valid columns of an unfinished choice (#368)', async () => {
  const infoOf = (config: Config): SettingsInfo => ({ configured: true, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }], config });
  const { result, rerender } = renderHook(({ info }) => useFlowPick(info, async () => undefined), { initialProps: { info: infoOf(withSource()) } });
  await waitFor(() => expect(result.current.isBusy).toBe(false));
  act(() => { result.current.choices.setSwitches({ ci: false }); });
  act(() => { const { rows, options, choices } = result.current; choices.setSource('delivery', rows[0].id, { ...options.sources[rows[0].id], columns: {} }); });
  expect(result.current.isValid).toBe(false);
  rerender({ info: infoOf({ ...withSource(), comb: { ...withSource().comb, sources: [{ ...withSource().comb.sources[0], switchAt: 'Plan' }] } }) });
  await act(async () => { expect(await result.current.apply()).toBeUndefined(); });
  expect([posts[0].sources![0].switchAt, posts[0].flows![0].stages[0].from, posts[0].flows![0].stages.some((s) => s.name === 'CI')]).toEqual(['Plan', { board: ['Ready', 'Waiting'] }, false]);
});

test('an invalid delay is never the last valid one, even while Done hides it, and does not hold a pick on the card, Settings opened in between (#368)', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<Host config={parseConfig(STARTING)} />);
  await openDialog(user);
  await user.click(screen.getByRole('switch', { name: 'CI' }));
  const after = screen.getByLabelText(t('template.done.after'));
  await user.clear(after);
  await user.type(after, '5dx');
  const done = (name: string) => screen.getAllByRole('radio').find((radio) => document.querySelector(`label[for="${radio.id}"]`)?.textContent?.startsWith(name))!;
  await user.click(done(t('template.done.rest', { done: 'Done' })));
  await user.click(done(t('template.done.delete')));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(posts).toHaveLength(1));
  expect([posts[0].flows![0].stages.some((s) => s.name === 'CI'), posts[0].flows![0].stages.at(-1)!.after]).toEqual([false, '5d']);
  rerender(<Host config={parseConfig(STARTING)} isSettingsOpen />);
  rerender(<Host config={parseConfig(STARTING)} />);
  await ready();
  await user.click(button(/^exploratory/));
  await waitFor(() => expect(posts).toHaveLength(2));
  expect([posts[1].flows![0].name, posts[1].flows![0].stages.at(-1)!.after]).toEqual(['exploratory', '5d']);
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
